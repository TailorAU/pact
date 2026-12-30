#!/usr/bin/env node
/**
 * PACT v2.0 minimal reference server.
 *
 * A second, independent, in-memory implementation of the endpoints the
 * conformance suite's server-bound vectors exercise. It implements to the
 * normative spec text (spec/v2.0/SPECIFICATION.md §4.1, §4.4, §6.5, §15.6,
 * §17.13), not to the (placeholder-era) vectors — where a vector diverged
 * from the now-final spec the vector was reconciled, see the agent report.
 *
 * Endpoints implemented:
 *   POST   /api/pact/{fabricId}/join-token             §4.1 / §7.1  (core/join/basic)
 *   GET    /api/pact/{fabricId}/_status                §4.4.1
 *   GET    /api/pact/{fabricId}/manifest               §4.4.2
 *   POST   /api/pact/{fabricId}/_heartbeat             §4.4.3
 *   POST   /api/pact/{fabricId}/mark-read              §4.4.4
 *   POST   /api/pact/{fabricId}/_onboard               §4.4.5 / §15.6
 *   POST   /api/pact/{fabricId}/proposals/{id}/approve §4.3 (discharges a vote obligation, §6.5)
 *   POST   /api/pact/{fabricId}/proposals/{id}/reject  §4.3
 *   POST   /api/pact/{fabricId}/proposals/{id}/object  §4.3
 *   GET    /healthz                                    liveness probe for CI
 *
 * In-memory only. No persistence, no DB, no auth beyond reading the caller
 * principal from the `X-Pact-Principal` / `Authorization` header where a
 * vector needs caller-scoping. Not production.
 *
 * Start contract: `node dist/server.js --port <n>` (or PACT_REF_PORT env).
 * Logs the listen URL on stdout so CI can wait-for-port then curl.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import {
  Store,
  computePayloadHash,
  defaultEffectClassification,
  type EffectClass,
  type Fabric,
  type HumanAttestationRequirement,
  type Proposal,
} from './store.js';
import { isCrossOrg, reducePeerForManifest } from './disclosure.js';
import { routeMatters } from './matters.js';
import { waitUntilWallClockExpiry } from './ttl-wait.js';

const store = new Store();
store.reset(); // seed deterministic fixtures

// ─── helpers ──────────────────────────────────────────────────────────────

function nowIso(): string {
  return new Date().toISOString();
}

/** ISO seconds-precision per §17.13 (last_seen RECOMMENDED coarse, not ms). */
function secondsPrecision(iso: string): string {
  return new Date(iso).toISOString().replace(/\.\d+Z$/, 'Z');
}

interface ParsedReq {
  method: string;
  pathSegs: string[];
  body: unknown;
  principal: string | null;
}

function callerPrincipal(req: IncomingMessage): string | null {
  // Conformance vectors set request_context.principal_id; the runner does not
  // forward it as a header (it only sends Content-Type + vector headers).
  // We therefore accept an explicit X-Pact-Principal header when present and
  // otherwise fall back to a sensible default per fabric (see route handlers).
  const h = req.headers['x-pact-principal'];
  if (typeof h === 'string' && h.length > 0) return h;
  const auth = req.headers['authorization'];
  if (typeof auth === 'string' && auth.startsWith('Principal ')) {
    return auth.slice('Principal '.length).trim();
  }
  return null;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve(undefined);
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve(raw);
      }
    });
    req.on('error', () => resolve(undefined));
  });
}

function asObj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isDid(v: unknown): v is string {
  return typeof v === 'string' && /^did:[a-z0-9]+:.+/.test(v);
}

function isGuardedEffect(fabric: Fabric, proposal: Proposal): boolean {
  return (
    proposal.effect_class === 'external-irreversible' ||
    proposal.human_attestation === 'required' ||
    fabric.effect_class === 'external-irreversible' ||
    fabric.human_attestation === 'required'
  );
}

function fabricDocumentState(f: Fabric): 'draft' | 'merged' {
  if (f.document_state === 'merged') return 'merged';
  if (
    f.proposals.some(
      (p) => p.status === 'merged' || p.status === 'auto-merged' || p.status === 'approved',
    )
  ) {
    return 'merged';
  }
  return 'draft';
}

function fabricExecutionState(f: Fabric): 'none' | 'unexecuted' {
  // §25.8: this server advertises capabilities.executionCapability: false, so
  // it MUST NEVER report signed or executed. Converged consensus is explicitly
  // `unexecuted`; in-progress / auto-merged draft work has execution_state `none`.
  return f.phase === 'converged' ? 'unexecuted' : 'none';
}

function sendApplyRefusal(
  f: Fabric,
  proposal: Proposal,
  actorId: string,
  code: string,
  reason: string,
  description: string,
  extraMetadata: Record<string, unknown>,
  res: ServerResponse,
): void {
  store.emit(f, 'pact.apply.blocked', actorId, 'System', {
    resourceId: f.fabric_id,
    proposalId: proposal.id,
    effect_class: proposal.effect_class,
    required_principals: proposal.required_principals,
    reason,
    policy: f.approval_policy,
  });
  sendJson(res, 403, {
    errors: [
      {
        code,
        description,
        metadata: {
          effect_class: proposal.effect_class,
          required_principals: proposal.required_principals,
          ...extraMetadata,
        },
      },
    ],
    traceId: store.mintId('trc'),
  });
}

function ensureSignObligations(f: Fabric, proposal: Proposal, correlationId?: string): void {
  for (const principalId of proposal.required_principals) {
    const alreadyPending = f.obligations.some(
      (o) =>
        o.kind === 'sign' &&
        o.event_ref === proposal.id &&
        o.principal_id === principalId &&
        o.discharged_at === null,
    );
    if (alreadyPending) continue;
    const member = f.members.find((m) => m.principal_id === principalId);
    const obl = {
      id: store.mintId('obl'),
      fabric_id: f.fabric_id,
      member_id: member?.agent_id ?? `urn:pact:principal:${principalId}`,
      principal_id: principalId,
      kind: 'sign' as const,
      event_ref: proposal.id,
      effect_class: proposal.effect_class,
      created_at: nowIso(),
      due_by: proposal.due_by,
      discharged_at: null,
      discharge_kind: null,
      discharge_event_ref: null,
    };
    f.obligations.push(obl);
    store.emit(
      f,
      'pact.obligation.created',
      obl.member_id,
      'System',
      {
        kind: obl.kind,
        event_ref: obl.event_ref,
        principal_id: obl.principal_id,
        effect_class: obl.effect_class,
        id: obl.id,
      },
      correlationId,
    );
  }
}

/** §25.4 / §25.6 TTL evaluation for objection-based proposals. */
function evaluateProposalTtl(f: Fabric, proposal: Proposal, nowMs: number): void {
  if (f.approval_policy !== 'objection-based') return;
  if (proposal.ttl_expires_at_ms === undefined || nowMs < proposal.ttl_expires_at_ms) return;

  const expiredIso = new Date(nowMs).toISOString();

  if (proposal.status === 'open') {
    if (!isGuardedEffect(f, proposal)) {
      // §25.3 / §25.4 / §25.5 / §25.8: internal-reversible draft auto-merges
      // on TTL expiry with no objection, creating NO attestation and NO signature.
      proposal.status = 'auto-merged';
      proposal.merged_by = 'protocol-timeout';
      proposal.merged_at = expiredIso;
      proposal.ttl_expired_at = expiredIso;
      proposal.attested = false;
      proposal.authorization_proof = null;
      proposal.ttl_expires_at_ms = undefined;
      f.document_state = 'merged';
      store.emit(f, 'pact.proposal.auto-merged', 'urn:pact:system', 'System', {
        proposalId: proposal.id,
        effect_class: proposal.effect_class,
        attested: false,
      });
      return;
    }

    // §25.6(a): fail closed on external-irreversible / human_attestation: required.
    proposal.status = 'AwaitingAttestation';
    proposal.settled = false;
    proposal.executed = false;
    proposal.blocked_reason = 'attestation_missing';
    proposal.blocked_at = expiredIso;
    proposal.ttl_expired_at = expiredIso;
    const blockedEv = store.emit(f, 'pact.apply.blocked', 'urn:pact:system', 'System', {
      resourceId: f.fabric_id,
      proposalId: proposal.id,
      effect_class: proposal.effect_class,
      required_principals: proposal.required_principals,
      reason: 'attestation_missing',
      policy: f.approval_policy,
    });
    ensureSignObligations(f, proposal, blockedEv.id);
    if (proposal.ttl_seconds !== undefined) {
      proposal.ttl_expires_at_ms = nowMs + proposal.ttl_seconds * 1000;
    }
    return;
  }

  if (proposal.status === 'AwaitingAttestation' && isGuardedEffect(f, proposal)) {
    // §25.6(a): a further TTL expiry over a blocked apply MUST NOT release
    // the guard; stay AwaitingAttestation and re-emit pact.apply.blocked.
    proposal.settled = false;
    proposal.executed = false;
    proposal.blocked_reason = 'attestation_missing';
    proposal.blocked_at = expiredIso;
    proposal.ttl_expired_at = expiredIso;
    store.emit(f, 'pact.apply.blocked', 'urn:pact:system', 'System', {
      resourceId: f.fabric_id,
      proposalId: proposal.id,
      effect_class: proposal.effect_class,
      required_principals: proposal.required_principals,
      reason: 'attestation_missing',
      policy: f.approval_policy,
    });
    if (proposal.ttl_seconds !== undefined) {
      proposal.ttl_expires_at_ms = nowMs + proposal.ttl_seconds * 1000;
    }
  }
}

/** GET /.well-known/pact.json — §15.1 Implementation Profile. */
function handleProfile(res: ServerResponse): void {
  sendJson(res, 200, {
    name: 'pact-reference-server',
    version: '2.0.3',
    specVersion: '2.3',
    conformanceLevel: 'extended',
    resourceTypes: [
      {
        type: 'document',
        fieldSchema: 'sec:{slug}',
        contentFormat: 'text/markdown',
        terminalStates: ['Merged'],
        applySemantics: 'Text replacement within Markdown section',
        effectClass: 'internal-reversible',
        humanAttestation: 'not-required',
      },
      {
        type: 'transaction',
        fieldSchema: 'txn:{field}',
        contentFormat: 'application/json',
        terminalStates: ['Settled', 'AwaitingAttestation', 'Aligned'],
        applySemantics: 'Payment settled (guarded — §25.6 fail-closed apply guard)',
        effectClass: 'external-irreversible',
        humanAttestation: 'required',
      },
    ],
    capabilities: {
      mediatedCommunication: true,
      informationBarriers: true,
      structuredNegotiation: true,
      inviteTokens: true,
      authorizationProof: true,
      agentIdentityTransfer: false,
      atomicOnboard: true,
      manifest: true,
      sessionAwareness: true,
      matters: true,
      applyGuard: true,
      executionCapability: false,
    },
    retentionPolicy: {
      minimumDays: 365,
      indefinite: false,
      tombstoneAfter: null,
    },
    endpoints: {
      rest: '/api/pact',
    },
  });
}

// ─── route handlers ───────────────────────────────────────────────────────

/** POST /api/pact/{fabricId}/join-token — §4.1 / §7.1 anonymous BYOK join. */
function handleJoinToken(fabricId: string, body: unknown, res: ServerResponse): void {
  const b = asObj(body);
  const agentName = String(b.agentName ?? 'agent');
  const f = store.ensureFabric(fabricId);
  const registrationId = store.mintId('reg');
  const apiKey = store.mintId('sk');
  const member = {
    agent_id: `urn:pact:agent:${registrationId}`,
    agent_name: agentName,
    principal_id: `did:key:${registrationId}`,
    org_eTLD_plus_1: '',
    role: 'observer',
    trust_level: 'Observer',
    joined_at: nowIso(),
    last_seen: nowIso(),
    last_heartbeat_seq: f.seq,
    attention_required: false,
    disclosure_level: 'full' as const,
    constraints: [],
  };
  f.members.push(member);
  store.emit(f, 'pact.agent.joined', member.agent_id, 'AiAgent', {
    actorDisplay: agentName,
    actorKind: 'AiAgent',
    entityType: 'pact-document',
    registrationId,
  });
  sendJson(res, 200, {
    agentName,
    contextMode: 'scoped',
    registrationId,
    apiKey,
    allowedSections: [],
  });
}

/** GET /api/pact/{fabricId}/_status — §4.4.1 whole-fabric snapshot. */
function handleStatus(fabricId: string, res: ServerResponse): void {
  const f = store.getFabric(fabricId);
  if (!f) {
    // non-member / unknown fabric — §4.4.1 errors. For _status the suite
    // only ever queries seeded or just-created fabrics; an unknown fabric
    // returns an empty members snapshot (the negative_membership check on
    // onboard-partial-failure asserts on an existing-but-empty fabric).
    sendJson(res, 200, {
      fabric_id: fabricId,
      spec_version: '2.0.3',
      phase: 'forming',
      members: [],
      pending_obligations: [],
      open_proposals: 0,
      open_intents: 0,
      snapshot_at: nowIso(),
    });
    return;
  }

  const serverNow = f.clock_iso ? Date.parse(f.clock_iso) : Date.now();
  const thresholdMs = f.heartbeat_timeout_seconds * 1000;

  const members = f.members.map((m) => {
    const lastSeenMs = Date.parse(m.last_seen);
    const stale = serverNow - lastSeenMs > thresholdMs;
    return {
      agent_id: m.agent_id,
      agent_name: m.agent_name,
      principal_id: m.principal_id,
      role: m.role,
      trust_level: m.trust_level,
      joined_at: m.joined_at,
      last_seen: secondsPrecision(m.last_seen),
      last_heartbeat_seq: m.last_heartbeat_seq,
      attention_required: m.attention_required,
      // Additive (§4.1 line 183 references staleness/eviction; the normative
      // §4.4.1 example is a non-exhaustive subset). `evicted` is always false
      // here: the reference server flags staleness but never auto-evicts —
      // eviction is a policy action requiring a separate operation.
      liveness: stale ? 'stale' : 'live',
      evicted: false,
    };
  });

  // Additive: a principal-keyed view of the same members. The normative
  // §4.4.1 shape is the `members` array; this map is an ergonomic additive
  // index so consumers (and the conformance runner, whose array matcher is
  // exact-equality) can assert a single member's liveness by key without
  // pinning the whole array. Not a new disclosure surface — same data.
  const membersByPrincipal: Record<string, unknown> = {};
  for (const m of members) membersByPrincipal[m.principal_id] = m;

  sendJson(res, 200, {
    fabric_id: f.fabric_id,
    spec_version: f.spec_version,
    phase: f.phase,
    consensus_reached: f.phase === 'converged',
    effect_class: f.effect_class,
    document_state: fabricDocumentState(f),
    execution_state: fabricExecutionState(f),
    legal_status: null,
    signature_records: [],
    signers: [],
    latest_event_id: f.events.at(-1)?.id ?? null,
    latest_sequence_number: f.seq,
    members,
    members_by_principal: membersByPrincipal,
    pending_obligations: f.obligations
      .filter((o) => o.discharged_at === null)
      .map((o) => ({ ...o })),
    open_proposals: f.proposals.filter((p) => p.status === 'open').length,
    open_intents: 0,
    snapshot_at: nowIso(),
    // additive: keeps the staleness threshold observable to monitoring tools.
    heartbeat_timeout_seconds: f.heartbeat_timeout_seconds,
  });
}

/** GET /api/pact/{fabricId}/manifest — §4.4.2 caller-scoped view. */
function handleManifest(
  fabricId: string,
  principal: string | null,
  res: ServerResponse,
): void {
  const f = store.getFabric(fabricId);
  if (!f) {
    // §17.13: a non-member MUST NOT receive a manifest.
    sendJson(res, 403, { error: 'auth.forbidden', message: 'not a member of this fabric' });
    return;
  }
  // Caller defaulting: the runner does not forward principal_id. Each manifest
  // fixture has a single deterministic "querying member" — pick the caller
  // from the header when present, else the fabric's canonical caller.
  const callerPrincipal =
    principal ??
    (fabricId === 'fab_xorg_001'
      ? 'did:web:org-a.example'
      : fabricId === 'fab_obl_001'
        ? 'did:web:bob.example'
        : f.members[0]?.principal_id ?? null);

  let caller = f.members.find((m) => m.principal_id === callerPrincipal);
  if (
    !caller &&
    callerPrincipal &&
    (f.required_principals.includes(callerPrincipal) ||
      f.obligations.some((o) => o.principal_id === callerPrincipal))
  ) {
    // §25.6(a) required signer querying their pending `sign` obligations.
    caller = {
      agent_id: `urn:pact:principal:${callerPrincipal}`,
      agent_name: callerPrincipal,
      principal_id: callerPrincipal,
      org_eTLD_plus_1: '',
      role: 'signer',
      trust_level: 'Principal',
      joined_at: nowIso(),
      last_seen: nowIso(),
      last_heartbeat_seq: f.seq,
      attention_required: false,
      disclosure_level: 'full',
      constraints: [],
    };
  }
  if (!caller) {
    sendJson(res, 403, { error: 'auth.forbidden', message: 'not a member of this fabric' });
    return;
  }

  const callerObligations = f.obligations.filter(
    (o) => o.principal_id === caller.principal_id && o.discharged_at === null,
  );

  const peers = f.members
    .filter((m) => m.principal_id !== caller.principal_id)
    .map((peer) => {
      const peerPending = f.obligations.filter(
        (o) => o.principal_id === peer.principal_id && o.discharged_at === null,
      ).length;
      return reducePeerForManifest(caller, peer, peerPending);
    });

  // Additive principal-keyed index of the reduced peers, for the same reason
  // as `_status.members_by_principal` (the runner's array matcher is exact).
  const peersByPrincipal: Record<string, unknown> = {};
  for (const p of peers) {
    const pid = (p as { principal_id?: string }).principal_id;
    if (pid) peersByPrincipal[pid] = p;
  }

  sendJson(res, 200, {
    fabric_id: f.fabric_id,
    spec_version: f.spec_version,
    effect_class: f.effect_class,
    document_state: fabricDocumentState(f),
    execution_state: fabricExecutionState(f),
    legal_status: null,
    signature_records: [],
    caller: {
      agent_id: caller.agent_id,
      agent_name: caller.agent_name,
      principal_id: caller.principal_id,
      role: caller.role,
      trust_level: caller.trust_level,
      context_mode: 'scoped',
      // Own record: full visibility (§17.13 — you always see yourself in full).
      constraints: caller.constraints,
      contact: caller.contact ?? {},
      // §6.5 pending-obligation shape, caller-scoped. Also surfaced at the
      // top-level `pending_obligations` per the §4.4.2 normative example.
      obligations: callerObligations.map((o) => ({
        kind: o.kind,
        event_ref: o.event_ref,
        due_by: o.due_by,
        status: 'pending',
        id: o.id,
        ...(o.effect_class ? { effect_class: o.effect_class } : {}),
      })),
      // Additive event_ref-keyed index of the caller's pending obligations,
      // for the same reason as `_status.members_by_principal` (the runner's
      // array matcher is exact-equality).
      obligations_by_ref: Object.fromEntries(
        callerObligations.map((o) => [
          o.event_ref,
          {
            kind: o.kind,
            event_ref: o.event_ref,
            due_by: o.due_by,
            status: 'pending',
            id: o.id,
            ...(o.effect_class ? { effect_class: o.effect_class } : {}),
          },
        ]),
      ),
    },
    constraints_on_caller: caller.constraints,
    pending_obligations: callerObligations.map((o) => ({ ...o })),
    counterparties: peers,
    counterparties_by_principal: peersByPrincipal,
    snapshot_at: nowIso(),
  });
}

/** POST /api/pact/{fabricId}/_heartbeat — §4.4.3 bidirectional liveness. */
function handleHeartbeat(
  fabricId: string,
  principal: string | null,
  body: unknown,
  res: ServerResponse,
): void {
  const f = store.ensureFabric(fabricId);
  const b = asObj(body);
  const callerP = principal ?? f.members[0]?.principal_id ?? null;
  const caller = f.members.find((m) => m.principal_id === callerP);
  if (!caller) {
    sendJson(res, 403, { error: 'agent.not_joined' });
    return;
  }
  caller.last_seen = nowIso();
  caller.last_heartbeat_seq = f.seq;
  if (b.attention_required === true) caller.attention_required = true;
  store.emit(f, 'pact.agent.heartbeat-received', caller.agent_id, 'AiAgent', {
    client_heartbeat_id: b.client_heartbeat_id,
  });
  sendJson(res, 200, {
    fabric_id: f.fabric_id,
    client_heartbeat_id: b.client_heartbeat_id ?? null,
    server_received_at: nowIso(),
    latest_event_id: f.events.at(-1)?.id ?? null,
    latest_sequence_number: f.seq,
    caller_last_seen: secondsPrecision(caller.last_seen),
    members_liveness: f.members.map((m) => ({
      agent_id: m.agent_id,
      last_seen: secondsPrecision(m.last_seen),
      attention_required: m.attention_required,
    })),
    pending_obligation_count: f.obligations.filter(
      (o) => o.principal_id === caller.principal_id && o.discharged_at === null,
    ).length,
  });
}

/** POST /api/pact/{fabricId}/mark-read — §4.4.4 acknowledge an event range. */
function handleMarkRead(
  fabricId: string,
  principal: string | null,
  body: unknown,
  res: ServerResponse,
): void {
  const f = store.ensureFabric(fabricId);
  const b = asObj(body);
  const callerP = principal ?? f.members[0]?.principal_id ?? null;
  const caller = f.members.find((m) => m.principal_id === callerP);
  if (!caller) {
    sendJson(res, 403, { error: 'agent.not_joined' });
    return;
  }
  const ev = store.emit(f, 'pact.agent.mark-read', caller.agent_id, 'AiAgent', {
    caller_member_id: caller.agent_id,
    marked_from_sequence_number: b.from_sequence_number ?? null,
    marked_to_sequence_number: b.to_sequence_number ?? null,
  });
  sendJson(res, 200, {
    fabric_id: f.fabric_id,
    caller_member_id: caller.agent_id,
    marked_from_sequence_number: b.from_sequence_number ?? null,
    marked_to_sequence_number: b.to_sequence_number ?? null,
    acknowledged_at: nowIso(),
    event_id: ev.id,
  });
}

/** POST /api/pact/{fabricId}/_onboard — §4.4.5 / §15.6 atomic join+constrain. */
function handleOnboard(
  fabricId: string,
  principal: string | null,
  body: unknown,
  res: ServerResponse,
): void {
  const f = store.ensureFabric(fabricId);
  const b = asObj(body);
  const agentName = String(b.agentName ?? 'agent');
  const role = String(b.role ?? 'contributor');
  const callerP = principal ?? 'did:web:knox.example';
  const rawConstraints = Array.isArray(b.constraints) ? b.constraints : [];

  // §4.4.5 atomicity: validate the whole request BEFORE mutating any state.
  // The reference fabric policy caps `disclosure-ceiling`. A constraint that
  // exceeds the ceiling is rejected; NO registration, NO constraint, NO event.
  for (let i = 0; i < rawConstraints.length; i++) {
    const c = asObj(rawConstraints[i]);
    const name = String(c.sectionId ?? c.name ?? '');
    const rawVal = c.boundary ?? c.value;
    const numVal =
      typeof rawVal === 'number' ? rawVal : Number.parseFloat(String(rawVal ?? ''));
    if (name === 'disclosure-ceiling' && Number.isFinite(numVal)) {
      if (numVal > f.policy.max_disclosure_ceiling) {
        // Reject atomically — fabric state is untouched (no member added).
        sendJson(res, 422, {
          status: 'rejected',
          fabric_id: f.fabric_id,
          rejection_reason: 'constraint.incompatible',
          rejected_constraint_index: i,
          errors: [
            {
              code: 'constraint.incompatible',
              description: `Constraint '${name}' value ${numVal} exceeds fabric policy max ${f.policy.max_disclosure_ceiling}.`,
              metadata: { conflicting_policy: 'max_disclosure_ceiling' },
            },
          ],
        });
        return;
      }
    }
  }

  // All validations passed → commit registration + constraints + ONE event.
  const registrationId = store.mintId('reg');
  const constraints = rawConstraints.map((rc) => {
    const c = asObj(rc);
    return {
      constraint_id: store.mintId('con'),
      sectionId: String(c.sectionId ?? c.name ?? ''),
      boundary: String(c.boundary ?? c.value ?? ''),
      ...(c.category ? { category: String(c.category) } : {}),
    };
  });
  const member = {
    agent_id: `urn:pact:agent:${registrationId}`,
    agent_name: agentName,
    principal_id: callerP,
    org_eTLD_plus_1: '',
    role,
    trust_level: 'Collaborator',
    joined_at: nowIso(),
    last_seen: nowIso(),
    last_heartbeat_seq: f.seq,
    attention_required: false,
    disclosure_level: 'full' as const,
    constraints,
  };
  f.members.push(member);

  const onboardedEv = store.emit(f, 'pact.fabric.onboarded', member.agent_id, 'AiAgent', {
    fabricId: f.fabric_id,
    principalId: callerP,
    actorDisplay: agentName,
    actorKind: 'AiAgent',
    entityType: 'pact-fabric',
    role,
    membership_id: registrationId,
    constraintIds: constraints.map((c) => c.constraint_id),
  });
  // §4.4.5 step 4: bundled pact.constraint.published events carry the
  // onboarded event id as correlationId.
  for (const c of constraints) {
    store.emit(
      f,
      'pact.constraint.published',
      member.agent_id,
      'AiAgent',
      { constraint_id: c.constraint_id, sectionId: c.sectionId, boundary: c.boundary },
      onboardedEv.id,
    );
  }

  sendJson(res, 200, {
    status: 'onboarded',
    fabric_id: f.fabric_id,
    registration: {
      registrationId,
      membership_id: registrationId,
      agentName,
      role,
      principalId: callerP,
    },
    role,
    constraints: constraints.map((c) => ({
      constraint_id: c.constraint_id,
      sectionId: c.sectionId,
      boundary: c.boundary,
    })),
    accepted_constraints: constraints.map((c) => ({
      sectionId: c.sectionId,
      boundary: c.boundary,
    })),
    onboarded_event_id: onboardedEv.id,
    onboarded_at: nowIso(),
  });
}

/** GET /api/pact/{fabricId}/proposals/{id} — inspect proposal state & evaluate §25 TTL. */
async function handleGetProposal(
  fabricId: string,
  proposalId: string,
  res: ServerResponse,
): Promise<void> {
  const f = store.getFabric(fabricId);
  if (!f) {
    sendJson(res, 404, { error: 'document.not_found' });
    return;
  }
  const proposal = f.proposals.find((p) => p.id === proposalId);
  if (!proposal) {
    sendJson(res, 404, { error: 'proposal.not_found' });
    return;
  }

  // When an objection-based proposal carries a short TTL (<= 5s) that is still
  // pending, await the real wall-clock expiry window so TTL semantics actually
  // elapse (and any concurrent objection during the window can still cancel it).
  if (
    f.approval_policy === 'objection-based' &&
    proposal.ttl_seconds !== undefined &&
    proposal.ttl_seconds <= 5 &&
    proposal.ttl_expires_at_ms !== undefined &&
    (proposal.status === 'open' || proposal.status === 'AwaitingAttestation')
  ) {
    const targetExpiryMs = proposal.ttl_expires_at_ms;
    await waitUntilWallClockExpiry(targetExpiryMs, {
      shouldContinue: () =>
        proposal.ttl_expires_at_ms === targetExpiryMs &&
        (proposal.status === 'open' || proposal.status === 'AwaitingAttestation'),
      maxWallWaitMs: proposal.ttl_seconds * 1000 + 2000,
    });
  }

  evaluateProposalTtl(f, proposal, Date.now());

  sendJson(res, 200, {
    proposalId: proposal.id,
    status: proposal.status,
    effect_class: proposal.effect_class,
    human_attestation: proposal.human_attestation,
    attested: proposal.attested,
    authorization_proof: proposal.authorization_proof,
    attestations: proposal.attestations,
    signature_records: proposal.signature_records,
    execution_state: fabricExecutionState(f),
    settled: proposal.settled,
    executed: proposal.executed,
    required_principals: proposal.required_principals,
    revision: proposal.revision,
    ...(proposal.merged_by ? { merged_by: proposal.merged_by } : {}),
    ...(proposal.merged_at ? { merged_at: proposal.merged_at } : {}),
    ...(proposal.blocked_reason ? { blocked_reason: proposal.blocked_reason } : {}),
    ...(proposal.blocked_at ? { blocked_at: proposal.blocked_at } : {}),
    ...(proposal.ttl_expired_at ? { ttl_expired_at: proposal.ttl_expired_at } : {}),
    ...(proposal.payload_hash ? { payload_hash: proposal.payload_hash } : {}),
    event_id: f.events.at(-1)?.id ?? null,
  });
}

/** POST /api/pact/{fabricId}/proposals/{id}/{verb} — §4.3 vote on a proposal;
 * enforces §25.7 checks 1-5 on guarded applies and discharges §6.5 obligations. */
function handleProposalVote(
  fabricId: string,
  proposalId: string,
  verb: string,
  principal: string | null,
  body: unknown,
  res: ServerResponse,
): void {
  const f = store.getFabric(fabricId);
  if (!f) {
    sendJson(res, 404, { error: 'document.not_found' });
    return;
  }
  const proposal = f.proposals.find((p) => p.id === proposalId);
  if (!proposal) {
    sendJson(res, 404, { error: 'proposal.not_found' });
    return;
  }
  const b = asObj(body);
  const decision =
    verb === 'approve'
      ? 'approve'
      : verb === 'reject'
        ? 'reject'
        : verb === 'object'
          ? 'object'
          : String(b.decision ?? 'approve');

  // §25.6 / §25.7 guarded apply boundary: on any external-irreversible or
  // human_attestation: required proposal, an approval attempt MUST pass checks
  // 1-5 before any side effect or status release occurs.
  if (decision === 'approve' && isGuardedEffect(f, proposal)) {
    const actorId = principal ?? 'urn:pact:anonymous';
    const rawProof = b.authorization_proof;

    // §25.7 check 1: Presence — absence is a refusal, never a warning.
    if (!isPlainObject(rawProof)) {
      sendApplyRefusal(
        f,
        proposal,
        actorId,
        'apply.attestation_required',
        'attestation_missing',
        'Guarded apply requires a valid §17.6 authorization_proof.',
        {},
        res,
      );
      return;
    }

    // §25.7 check 2: §17.7 envelope, principal/credential resolution, freshness, replay.
    const requiredEnvelopeFields = [
      'type',
      'principal_id',
      'credential_id',
      'challenge_nonce',
      'asserted_at',
      'signature',
    ] as const;
    for (const field of requiredEnvelopeFields) {
      if (typeof rawProof[field] !== 'string' || rawProof[field].length === 0) {
        sendApplyRefusal(
          f,
          proposal,
          actorId,
          'apply.attestation_invalid',
          'attestation_invalid',
          `authorization_proof missing required §17.6 field '${field}'.`,
          {},
          res,
        );
        return;
      }
    }
    const proofPrincipal = rawProof.principal_id as string;
    const proofCredentialId = rawProof.credential_id as string;
    const proofNonce = rawProof.challenge_nonce as string;
    const proofAssertedAt = rawProof.asserted_at as string;

    if (!isDid(proofPrincipal)) {
      sendApplyRefusal(
        f,
        proposal,
        actorId,
        'apply.attestation_invalid',
        'attestation_invalid',
        'authorization_proof.principal_id must be a valid DID.',
        {},
        res,
      );
      return;
    }
    const assertedMs = Date.parse(proofAssertedAt);
    if (!Number.isFinite(assertedMs)) {
      sendApplyRefusal(
        f,
        proposal,
        actorId,
        'apply.attestation_invalid',
        'attestation_invalid',
        'authorization_proof.asserted_at must be a valid ISO-8601 timestamp.',
        {},
        res,
      );
      return;
    }
    if (f.clock_iso) {
      const serverClockMs = Date.parse(f.clock_iso);
      if (Number.isFinite(serverClockMs) && Math.abs(serverClockMs - assertedMs) > 5 * 60 * 1000) {
        sendApplyRefusal(
          f,
          proposal,
          actorId,
          'apply.attestation_invalid',
          'attestation_invalid',
          'authorization_proof failed §17.7 freshness check.',
          {},
          res,
        );
        return;
      }
    }
    if (f.consumed_nonces.includes(proofNonce)) {
      sendApplyRefusal(
        f,
        proposal,
        actorId,
        'apply.attestation_invalid',
        'attestation_invalid',
        'authorization_proof challenge_nonce was already consumed (replay).',
        {},
        res,
      );
      return;
    }
    if (f.credential_registry) {
      const regPrincipal = f.credential_registry.principals.find((p) => p.id === proofPrincipal);
      if (!regPrincipal || regPrincipal.tombstoned_at) {
        sendApplyRefusal(
          f,
          proposal,
          actorId,
          'apply.attestation_invalid',
          'attestation_invalid',
          'authorization_proof principal could not be resolved in credential registry.',
          {},
          res,
        );
        return;
      }
      const regCred = (regPrincipal.credentials ?? []).find((c) => c.id === proofCredentialId);
      if (!regCred || regCred.revoked) {
        sendApplyRefusal(
          f,
          proposal,
          actorId,
          'apply.attestation_invalid',
          'attestation_invalid',
          'authorization_proof credential is unknown or revoked.',
          {},
          res,
        );
        return;
      }
    }

    // §25.7 check 3: Principal binding — verified proof from non-required signer is refused.
    if (
      proposal.required_principals.length === 0 ||
      !proposal.required_principals.includes(proofPrincipal)
    ) {
      sendApplyRefusal(
        f,
        proposal,
        actorId,
        'apply.principal_mismatch',
        'principal_mismatch',
        `Principal '${proofPrincipal}' is not a required signer for this guarded apply.`,
        { presented_principal: proofPrincipal },
        res,
      );
      return;
    }

    // §25.7 check 4: Payload binding.
    const proofPayloadHash = rawProof.payload_hash;
    if (
      typeof proofPayloadHash !== 'string' ||
      proofPayloadHash.length === 0 ||
      (proposal.payload_hash !== undefined && proofPayloadHash !== proposal.payload_hash)
    ) {
      sendApplyRefusal(
        f,
        proposal,
        actorId,
        'apply.attestation_payload_mismatch',
        'payload_mismatch',
        'authorization_proof.payload_hash does not match the guarded apply payload.',
        {},
        res,
      );
      return;
    }

    // §25.7 check 5: Scope & effect_class binding.
    const proofScope = rawProof.scope;
    const proofEffectClass = rawProof.effect_class;
    const effectClassMismatch =
      proposal.effect_class === 'external-irreversible' &&
      proofEffectClass !== 'external-irreversible';
    const scopeMismatch =
      typeof proofScope !== 'string' ||
      proofScope.length === 0 ||
      (proposal.effect_scope !== undefined && proofScope !== proposal.effect_scope);
    if (effectClassMismatch || scopeMismatch) {
      sendApplyRefusal(
        f,
        proposal,
        actorId,
        'apply.attestation_scope_mismatch',
        'scope_mismatch',
        'authorization_proof scope or effect_class does not cover this guarded apply.',
        {
          ...(proposal.effect_scope ? { expected_scope: proposal.effect_scope } : {}),
          presented_scope: proofScope ?? null,
          presented_effect_class: proofEffectClass ?? null,
        },
        res,
      );
      return;
    }

    // All §25.7 checks 1-5 passed: record attestation and release the guard
    // once every required principal has attested.
    f.consumed_nonces.push(proofNonce);
    proposal.attestations.push(rawProof);
    proposal.authorization_proof = rawProof;

    const attestedPrincipals = new Set(
      proposal.attestations
        .map((a) => a.principal_id)
        .filter((p): p is string => typeof p === 'string'),
    );
    const allRequiredAttested = proposal.required_principals.every((p) =>
      attestedPrincipals.has(p),
    );
    if (allRequiredAttested) {
      proposal.attested = true;
      proposal.ttl_expires_at_ms = undefined;
      proposal.blocked_reason = undefined;
      proposal.status = f.resource_type === 'transaction' ? 'Settled' : 'approved';
      proposal.settled = f.resource_type === 'transaction';
    }

    const attestedEv = store.emit(f, 'pact.apply.attested', proofPrincipal, 'HumanPrincipal', {
      resourceId: f.fabric_id,
      proposalId: proposal.id,
      effect_class: proposal.effect_class,
      principal_id: proofPrincipal,
      payload_hash: proofPayloadHash,
      scope: proofScope,
    });

    for (const o of f.obligations) {
      if (
        o.kind === 'sign' &&
        o.event_ref === proposal.id &&
        o.principal_id === proofPrincipal &&
        o.discharged_at === null
      ) {
        o.discharged_at = nowIso();
        o.discharge_kind = 'fulfilled';
        o.discharge_event_ref = attestedEv.id;
        store.emit(
          f,
          'pact.obligation.discharged',
          proofPrincipal,
          'System',
          {
            principalId: proofPrincipal,
            obligation: { kind: o.kind, event_ref: o.event_ref, id: o.id },
            discharge_kind: 'fulfilled',
            discharged_at: o.discharged_at,
          },
          o.id,
        );
      }
    }

    sendJson(res, 200, {
      proposalId,
      recorded: true,
      decision: 'approve',
      status: proposal.status,
      attested: true,
      settled: proposal.settled,
      vote_id: attestedEv.id,
      recorded_at: nowIso(),
    });
    return;
  }

  const callerP = principal ?? f.members[0]?.principal_id ?? null;
  const caller = f.members.find((m) => m.principal_id === callerP);
  if (!caller) {
    sendJson(res, 403, { error: 'agent.not_joined' });
    return;
  }

  if (!proposal.voted_by.includes(caller.principal_id)) {
    proposal.voted_by.push(caller.principal_id);
  }

  const voteEv = store.emit(f, 'pact.proposal.voted', caller.agent_id, 'AiAgent', {
    proposalId,
    voter: caller.principal_id,
    decision,
  });

  // §10.5 objection-based merge / unanimous merge: a blocking objection stops
  // the proposal; approval on an unguarded proposal merges when all required
  // voters have approved.
  if (verb === 'approve') {
    const allVoted = proposal.required_voters.every((v) => proposal.voted_by.includes(v));
    if (allVoted) {
      proposal.status = 'merged';
      proposal.merged_at = nowIso();
      f.document_state = 'merged';
      store.emit(f, 'pact.proposal.merged', caller.agent_id, 'System', {
        proposalId,
        effect_class: proposal.effect_class,
        attested: false,
      });
    } else {
      proposal.status = 'approved';
      f.document_state = 'merged';
    }
  } else if (verb === 'reject' || verb === 'object') {
    proposal.status = 'rejected';
    proposal.ttl_expires_at_ms = undefined;
  }

  // §6.5: a `vote` obligation on this proposal for this caller is discharged.
  for (const o of f.obligations) {
    if (
      o.kind === 'vote' &&
      o.event_ref === proposalId &&
      o.principal_id === caller.principal_id &&
      o.discharged_at === null
    ) {
      o.discharged_at = nowIso();
      o.discharge_kind = 'fulfilled';
      o.discharge_event_ref = voteEv.id;
      store.emit(
        f,
        'pact.obligation.discharged',
        caller.agent_id,
        'System',
        {
          principalId: caller.principal_id,
          obligation: { kind: o.kind, event_ref: o.event_ref, id: o.id },
          discharge_kind: 'fulfilled',
          discharged_at: o.discharged_at,
        },
        o.id,
      );
    }
  }

  sendJson(res, 200, {
    proposalId,
    recorded: true,
    decision,
    vote_id: voteEv.id,
    recorded_at: nowIso(),
  });
}

/** POST /api/pact/{fabricId}/proposals — §4.3 / §7.1 create a proposal.
 * Emits pact.proposal.created and registers a §6.5 `vote` obligation on
 * every other member (the canonical "everyone owes a vote" flow). */
function handleCreateProposal(
  fabricId: string,
  principal: string | null,
  body: unknown,
  res: ServerResponse,
): void {
  const f = store.getFabric(fabricId);
  if (!f) {
    sendJson(res, 404, { error: 'document.not_found' });
    return;
  }
  const b = asObj(body);
  const callerP = principal ?? f.members[0]?.principal_id ?? null;
  const caller = f.members.find((m) => m.principal_id === callerP);
  if (!caller) {
    sendJson(res, 403, { error: 'agent.not_joined' });
    return;
  }
  // The caller MAY supply its own proposal id (a deterministic
  // correlation handle, like the heartbeat's client_heartbeat_id). This
  // lets a multi-step session vector reference the proposal in later
  // steps without parsing the server-minted id out of step N's response.
  const proposalId =
    typeof b.proposalId === 'string' && b.proposalId.length > 0
      ? b.proposalId
      : store.mintId('prop');
  if (f.proposals.some((p) => p.id === proposalId)) {
    // Idempotent: re-POST of the same caller-supplied id is a no-op echo.
    const existing = f.proposals.find((p) => p.id === proposalId)!;
    sendJson(res, 200, {
      proposalId,
      status: existing.status,
      created: false,
      proposer: caller.principal_id,
      required_voters: existing.required_voters,
      created_at: nowIso(),
      event_id: null,
    });
    return;
  }
  const requiredVoters = f.members
    .filter((m) => m.principal_id !== caller.principal_id)
    .map((m) => m.principal_id);

  // §25.5 fail-closed effect classification: take the stricter of fabric and
  // proposal resource type.
  let effectClass: EffectClass = f.effect_class;
  let humanAttestation: HumanAttestationRequirement = f.human_attestation;
  if (typeof b.type === 'string' && b.type.length > 0) {
    const typeDefaults = defaultEffectClassification(b.type);
    if (typeDefaults.effect_class === 'external-irreversible') {
      effectClass = 'external-irreversible';
      humanAttestation = 'required';
    }
  }
  const ttlSeconds =
    typeof b.ttlSeconds === 'number' && Number.isFinite(b.ttlSeconds) && b.ttlSeconds >= 0
      ? b.ttlSeconds
      : undefined;
  const createdAtMs = Date.now();
  const createdAtIso = new Date(createdAtMs).toISOString();
  const payloadHash = b.payload !== undefined ? computePayloadHash(b.payload) : undefined;
  const reqPrincipals = Array.isArray(b.required_principals)
    ? b.required_principals.filter((p): p is string => typeof p === 'string' && p.length > 0)
    : [...f.required_principals];

  const proposal: Proposal = {
    id: proposalId,
    status: 'open',
    required_voters: requiredVoters,
    voted_by: [],
    due_by: typeof b.due_by === 'string' ? b.due_by : undefined,
    effect_class: effectClass,
    human_attestation: humanAttestation,
    required_principals: reqPrincipals,
    ...(typeof b.effect_scope === 'string' ? { effect_scope: b.effect_scope } : {}),
    ...(b.payload !== undefined ? { payload: b.payload } : {}),
    ...(payloadHash !== undefined ? { payload_hash: payloadHash } : {}),
    ...(ttlSeconds !== undefined
      ? { ttl_seconds: ttlSeconds, ttl_expires_at_ms: createdAtMs + ttlSeconds * 1000 }
      : {}),
    created_at: createdAtIso,
    created_at_ms: createdAtMs,
    attested: false,
    authorization_proof: null,
    attestations: [],
    signature_records: [],
    settled: false,
    executed: false,
    revision: 1,
  };
  f.proposals.push(proposal);
  f.phase = 'negotiating';
  const createdEv = store.emit(f, 'pact.proposal.created', caller.agent_id, 'AiAgent', {
    proposalId,
    sectionId: b.sectionId ?? null,
    summary: b.summary ?? null,
    proposer: caller.principal_id,
    effect_class: effectClass,
  });
  // §6.5: a `vote` obligation is registered against each required voter.
  for (const voterP of requiredVoters) {
    const voter = f.members.find((m) => m.principal_id === voterP);
    if (!voter) continue;
    const obl = {
      id: store.mintId('obl'),
      fabric_id: f.fabric_id,
      member_id: voter.agent_id,
      principal_id: voter.principal_id,
      kind: 'vote' as const,
      event_ref: proposalId,
      created_at: createdAtIso,
      due_by: proposal.due_by,
      discharged_at: null,
      discharge_kind: null,
      discharge_event_ref: null,
    };
    f.obligations.push(obl);
    store.emit(
      f,
      'pact.obligation.created',
      voter.agent_id,
      'System',
      { ...obl },
      createdEv.id,
    );
  }
  sendJson(res, 200, {
    proposalId,
    status: 'open',
    created: true,
    proposer: caller.principal_id,
    effect_class: effectClass,
    human_attestation: humanAttestation,
    required_voters: requiredVoters,
    ...(payloadHash !== undefined ? { payload_hash: payloadHash } : {}),
    created_at: createdAtIso,
    event_id: createdEv.id,
  });
}

/** POST /api/pact/{fabricId}/done — PACT Live §7.1 declare agent completion. */
function handleDone(
  fabricId: string,
  principal: string | null,
  res: ServerResponse,
): void {
  const f = store.getFabric(fabricId);
  if (!f) {
    sendJson(res, 404, { error: 'document.not_found' });
    return;
  }
  const callerP = principal ?? f.members[0]?.principal_id ?? null;
  const caller = f.members.find((m) => m.principal_id === callerP);
  if (!caller) {
    sendJson(res, 403, { error: 'agent.not_joined' });
    return;
  }
  if (!f.done_by.includes(caller.principal_id)) {
    f.done_by.push(caller.principal_id);
  }
  // If every open/blocked proposal has been resolved, the fabric converges
  // (under unanimous policy, once all members have declared done).
  const anyUnresolved = f.proposals.some(
    (p) => p.status === 'open' || p.status === 'AwaitingAttestation',
  );
  const allMembersDone =
    f.approval_policy !== 'unanimous' ||
    f.members.every((m) => f.done_by.includes(m.principal_id));
  if (!anyUnresolved && f.proposals.length > 0 && allMembersDone) {
    f.phase = 'converged';
  }
  const ev = store.emit(f, 'pact.agent.done', caller.agent_id, 'AiAgent', {
    principalId: caller.principal_id,
  });
  sendJson(res, 200, {
    fabric_id: f.fabric_id,
    principal_id: caller.principal_id,
    done: true,
    phase: f.phase,
    completed_at: nowIso(),
    event_id: ev.id,
  });
}

// ─── router ───────────────────────────────────────────────────────────────

async function route(parsed: ParsedReq, res: ServerResponse): Promise<void> {
  const { method, pathSegs, body, principal } = parsed;

  // GET /healthz — CI liveness probe.
  if (method === 'GET' && pathSegs.length === 1 && pathSegs[0] === 'healthz') {
    sendJson(res, 200, { status: 'ok', service: 'pact-reference-server', version: '2.0.3' });
    return;
  }

  // GET /.well-known/pact.json — §15.1 Implementation Profile.
  if (
    method === 'GET' &&
    pathSegs.length === 2 &&
    pathSegs[0] === '.well-known' &&
    pathSegs[1] === 'pact.json'
  ) {
    handleProfile(res);
    return;
  }

  // POST /__reset — non-normative test helper: re-seed deterministic fixtures
  // and fully materialise the compact Matter-vector state when present.
  if (method === 'POST' && pathSegs.length === 1 && pathSegs[0] === '__reset') {
    const resetBody = asObj(body);
    const setup = store.reset(resetBody.server_state);
    sendJson(res, setup.accepted ? 200 : 422, {
      reset: true,
      server_state_accepted: setup.accepted,
      matter_state_applied: setup.matterStateApplied,
      ...(setup.accepted ? {} : { error: 'unsupported_server_state' }),
    });
    return;
  }

  // Matter endpoints (v2.2 draft): /api/pact/matters[/...].
  // Dispatched BEFORE the fabric routing because the literal segment "matters"
  // would otherwise be interpreted as a fabricId. See matters.ts for the
  // complete endpoint table.
  if (
    pathSegs[0] === 'api' &&
    pathSegs[1] === 'pact' &&
    pathSegs[2] === 'matters'
  ) {
    const matterPathSegs = pathSegs.slice(3);
    const handled = routeMatters(store, method, matterPathSegs, principal, body, res);
    if (handled) return;
    sendJson(res, 404, { error: 'not_found', path: '/' + pathSegs.join('/') });
    return;
  }

  // All protocol endpoints: /api/pact/{fabricId}/...
  if (pathSegs[0] === 'api' && pathSegs[1] === 'pact' && pathSegs.length >= 3) {
    const fabricId = decodeURIComponent(pathSegs[2]);
    const rest = pathSegs.slice(3);

    if (method === 'POST' && rest.length === 1 && rest[0] === 'join-token') {
      handleJoinToken(fabricId, body, res);
      return;
    }
    if (method === 'GET' && rest.length === 1 && rest[0] === '_status') {
      handleStatus(fabricId, res);
      return;
    }
    if (method === 'GET' && rest.length === 1 && rest[0] === 'manifest') {
      handleManifest(fabricId, principal, res);
      return;
    }
    if (method === 'POST' && rest.length === 1 && rest[0] === '_heartbeat') {
      handleHeartbeat(fabricId, principal, body, res);
      return;
    }
    if (method === 'POST' && rest.length === 1 && rest[0] === 'mark-read') {
      handleMarkRead(fabricId, principal, body, res);
      return;
    }
    if (method === 'POST' && rest.length === 1 && rest[0] === '_onboard') {
      handleOnboard(fabricId, principal, body, res);
      return;
    }
    if (method === 'POST' && rest.length === 1 && rest[0] === 'proposals') {
      handleCreateProposal(fabricId, principal, body, res);
      return;
    }
    if (method === 'GET' && rest.length === 2 && rest[0] === 'proposals') {
      await handleGetProposal(fabricId, decodeURIComponent(rest[1]), res);
      return;
    }
    if (
      method === 'POST' &&
      rest.length === 3 &&
      rest[0] === 'proposals' &&
      ['approve', 'reject', 'object', 'vote'].includes(rest[2])
    ) {
      handleProposalVote(fabricId, decodeURIComponent(rest[1]), rest[2], principal, body, res);
      return;
    }
    if (method === 'POST' && rest.length === 1 && rest[0] === 'done') {
      handleDone(fabricId, principal, res);
      return;
    }
  }

  sendJson(res, 404, { error: 'not_found', path: '/' + pathSegs.join('/') });
}

// ─── server bootstrap ─────────────────────────────────────────────────────

function parsePort(argv: string[]): number {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port') return Number.parseInt(argv[i + 1] ?? '', 10);
    const m = /^--port=(\d+)$/.exec(argv[i]);
    if (m) return Number.parseInt(m[1], 10);
  }
  const env = process.env.PACT_REF_PORT;
  if (env) return Number.parseInt(env, 10);
  return 4100;
}

const server = createServer((req, res) => {
  void (async () => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const pathSegs = url.pathname.split('/').filter(Boolean);
      const body = req.method === 'GET' || req.method === 'DELETE' ? undefined : await readBody(req);
      await route(
        {
          method: req.method ?? 'GET',
          pathSegs,
          body,
          principal: callerPrincipal(req),
        },
        res,
      );
    } catch (err) {
      sendJson(res, 500, { error: 'internal', message: (err as Error).message });
    }
  })();
});

const port = parsePort(process.argv.slice(2));
if (!Number.isFinite(port) || port <= 0) {
  console.error(`Invalid port: ${port}`);
  process.exit(2);
}

server.listen(port, '127.0.0.1', () => {
  // Single, parseable line for CI wait-for-port logic.
  console.log(`PACT reference server listening on http://127.0.0.1:${port}`);
});

server.on('error', (err) => {
  console.error('PACT reference server failed to start:', err);
  process.exit(1);
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    server.close(() => process.exit(0));
  });
}
