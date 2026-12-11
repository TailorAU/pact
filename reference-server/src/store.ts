/**
 * In-memory state model for the PACT reference server.
 *
 * This is deliberately minimal — it exists to make the v2.0 conformance
 * suite's server-bound vectors executable and to be a second independent
 * implementation, not to be production. No persistence, no DB, no auth
 * beyond what a conformance vector exercises.
 *
 * The shapes here follow spec/v2.0/SPECIFICATION.md §4.1, §4.4, §6.5,
 * §15.6 and §17.13. Where a field is additive (not in the normative
 * response example but not forbidden — the spec response examples are
 * non-exhaustive `subset` shapes), it is marked so in a comment.
 */

import { createHash } from 'node:crypto';

export type Phase = 'forming' | 'negotiating' | 'converged' | 'escalated' | 'closed';
export type Liveness = 'live' | 'stale';
export type EffectClass = 'internal-reversible' | 'external-irreversible';
export type HumanAttestationRequirement = 'required' | 'not-required';
export type ApprovalPolicy = 'auto' | 'single' | 'majority' | 'unanimous' | 'objection-based';
export type ProposalStatus =
  | 'open'
  | 'approved'
  | 'merged'
  | 'auto-merged'
  | 'AwaitingAttestation'
  | 'Settled'
  | 'rejected'
  | 'withdrawn';

export interface CredentialRegistryCredential {
  id: string;
  revoked?: boolean;
  public_key?: string;
  type?: string;
}

export interface CredentialRegistryPrincipal {
  id: string;
  credentials?: CredentialRegistryCredential[];
  tombstoned_at?: string;
}

export interface CredentialRegistry {
  version?: string;
  principals: CredentialRegistryPrincipal[];
}

/** §25.5 fail-closed effect classification floor (spec/v2.3/resource-types.yaml). */
export function defaultEffectClassification(resourceType: string): {
  effect_class: EffectClass;
  human_attestation: HumanAttestationRequirement;
} {
  if (resourceType === 'document' || resourceType === 'fact') {
    return { effect_class: 'internal-reversible', human_attestation: 'not-required' };
  }
  // Unclassified is not internal (§25.5): transaction, record, and any unknown
  // resource type fail closed to external-irreversible / required.
  return { effect_class: 'external-irreversible', human_attestation: 'required' };
}

/** Deterministic RFC 8785-style canonical JSON serialization for payload hashing. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

/** §25.7 check 4: base64url SHA-256 of canonical JSON payload. */
export function computePayloadHash(payload: unknown): string {
  return createHash('sha256').update(canonicalJson(payload), 'utf8').digest('base64url');
}

/** A published constraint (§4.4.5 / §10.3). */
export interface Constraint {
  constraint_id: string;
  sectionId: string;
  boundary: string;
  category?: string;
}

/** Pending obligation — §6.5 `pending-obligation.json` shape. */
export interface Obligation {
  id: string;
  fabric_id: string;
  member_id: string;
  /** principal that owes the action — used for caller-scoping the manifest. */
  principal_id: string;
  kind: 'vote' | 'respond' | 'sign' | 'ack';
  event_ref: string;
  effect_class?: EffectClass;
  created_at: string;
  due_by?: string;
  discharged_at: string | null;
  discharge_kind: 'fulfilled' | 'superseded' | 'timed_out' | 'escalated' | null;
  discharge_event_ref: string | null;
}

export interface Member {
  agent_id: string;
  agent_name: string;
  principal_id: string;
  /** registrable-domain (eTLD+1) for the §15.4 cross-org determination. */
  org_eTLD_plus_1: string;
  role: string;
  trust_level: string;
  joined_at: string;
  /** ISO 8601 — when the server last heard from this member (§4.1 / §4.4.3). */
  last_seen: string;
  last_heartbeat_seq: number;
  attention_required: boolean;
  /** §10.3 graduated disclosure level applied to cross-org peers. */
  disclosure_level: 'full' | 'summary' | 'constraint' | 'category';
  constraints: Constraint[];
  /** caller contact metadata — PII, elided cross-org per §17.13. */
  contact?: { email?: string; escalation_hook?: string };
}

export interface PactEvent {
  id: string;
  event_type: string;
  epochMs: number;
  sequenceNumber: number;
  actorId: string;
  actorKind: string;
  payloadJson: Record<string, unknown>;
  correlationId?: string;
}

export interface Proposal {
  id: string;
  status: ProposalStatus;
  required_voters: string[];
  voted_by: string[];
  due_by?: string;
  // §25 execution-boundary state
  effect_class: EffectClass;
  human_attestation: HumanAttestationRequirement;
  required_principals: string[];
  effect_scope?: string;
  payload?: unknown;
  payload_hash?: string;
  ttl_seconds?: number;
  created_at: string;
  created_at_ms: number;
  ttl_expires_at_ms?: number;
  ttl_expired_at?: string;
  merged_at?: string;
  merged_by?: string;
  blocked_at?: string;
  blocked_reason?: string;
  attested: boolean;
  authorization_proof: Record<string, unknown> | null;
  attestations: Record<string, unknown>[];
  signature_records: Record<string, unknown>[];
  settled: boolean;
  executed: boolean;
  revision: number;
}

export interface Fabric {
  fabric_id: string;
  spec_version: string;
  phase: Phase;
  members: Member[];
  obligations: Obligation[];
  proposals: Proposal[];
  events: PactEvent[];
  /** policy ceilings used by _onboard constraint validation (§4.4.5 / §15.6). */
  policy: { max_disclosure_ceiling: number };
  /** §4.4.1 staleness threshold — additive (spec §4.1 line 183 references staleness). */
  heartbeat_timeout_seconds: number;
  /** server "now" override used only by deterministic fixtures. */
  clock_iso?: string;
  /** §25 execution-boundary metadata */
  resource_type: string;
  effect_class: EffectClass;
  human_attestation: HumanAttestationRequirement;
  approval_policy: ApprovalPolicy;
  required_principals: string[];
  credential_registry?: CredentialRegistry;
  consumed_nonces: string[];
  done_by: string[];
  document_state: 'draft' | 'merged';
  seq: number;
}

// ─── Matter (v2.2 draft — docs/v2-prep/matters-spec-draft.md) ──────────────
// A Matter is a long-lived container that groups N peer fabrics under a
// shared participant set, exposes a typed side-channel, and surfaces a
// cross-fabric manifest. Per the RFC at docs/v2-prep/rfc-matters-multi-fabric.md
// the leans implemented here:
//   - a fabric MAY belong to multiple Matters (no exclusivity)
//   - Matter membership is eligibility, NOT automatic fabric enrollment
//   - closing a Matter does NOT close the attached fabrics
// Identity and disclosure all reuse §17 / §23 / §17.13 — no new primitive.

export type MatterPhase = 'open' | 'active' | 'closed';

export interface MatterMember {
  principal_id: string;
  display_name: string;
  /** owner = can attach/detach + add members + close; participant = can post + read. */
  role: 'owner' | 'participant';
  joined_at: string;
  /** registrable-domain (eTLD+1) for §17.13 cross-org reduction. Cached for speed. */
  org_eTLD_plus_1: string;
}

export interface MatterFabricAttachment {
  resourceId: string;
  attached_at: string;
  attached_by: string;
}

/** A typed side-channel message — the wire shape for `pact.matter.message`.
 * Per the RFC (maintainer call 2026-05-24): TYPED EVENTS ONLY, no chat-product
 * surface. UIs MAY render as chat; the wire format is structured events. */
export interface MatterMessage {
  id: string;
  sender_principal: string;
  posted_at: string;
  body: {
    /** `text` is the v0.1 format; `proposal-ref` / `obligation-ref` etc. land later. */
    format: 'text';
    content: string;
  };
  /** optional cross-link to a section of an attached fabric. */
  references?: { fabric_id: string; section_id?: string };
}

export interface Matter {
  matter_id: string;
  spec_version: string;
  name: string;
  phase: MatterPhase;
  members: MatterMember[];
  fabrics: MatterFabricAttachment[];
  messages: MatterMessage[];
  events: PactEvent[];
  opened_at: string;
  opened_by: string;
  closes_at: string | null;
  closed_at: string | null;
  seq: number;
}

export interface ConformanceStateSetup {
  accepted: boolean;
  matterStateApplied: boolean;
}

const SPEC_VERSION = '2.0.3';
const MATTERS_DRAFT_VERSION = '2.2';

// Local re-implementation of the §15.4 registrable-domain helper, to avoid a
// store.ts ↔ disclosure.ts circular dep. Same last-two-labels heuristic the
// reference disclosure module uses (production needs the Public Suffix List).
function registrableDomainFromPrincipal(principalId: string): string {
  const m = /^did:web:([^/]+)/.exec(principalId);
  const host = m ? m[1] : principalId;
  const labels = host.split('.');
  if (labels.length <= 2) return host;
  return labels.slice(-2).join('.');
}

export class Store {
  private fabrics = new Map<string, Fabric>();
  private matters = new Map<string, Matter>();
  private idCounter = 0;

  private nextId(prefix: string): string {
    this.idCounter += 1;
    return `${prefix}_${this.idCounter.toString(36)}${Date.now().toString(36)}`;
  }

  getFabric(id: string): Fabric | undefined {
    return this.fabrics.get(id);
  }

  // ─── Matter accessors (v2.2 draft) ─────────────────────────────────────

  getMatter(id: string): Matter | undefined {
    return this.matters.get(id);
  }

  listMatters(): Matter[] {
    return Array.from(this.matters.values());
  }

  createMatter(name: string, openedBy: string, openedByDisplay: string): Matter {
    const id = this.nextId('mtr');
    const now = new Date().toISOString();
    const ownerOrgETLD = registrableDomainFromPrincipal(openedBy);
    const m: Matter = {
      matter_id: id,
      spec_version: MATTERS_DRAFT_VERSION,
      name,
      phase: 'open',
      members: [
        {
          principal_id: openedBy,
          display_name: openedByDisplay,
          role: 'owner',
          joined_at: now,
          org_eTLD_plus_1: ownerOrgETLD,
        },
      ],
      fabrics: [],
      messages: [],
      events: [],
      opened_at: now,
      opened_by: openedBy,
      closes_at: null,
      closed_at: null,
      seq: 0,
    };
    this.matters.set(id, m);
    return m;
  }

  registerMatter(m: Matter): void {
    this.matters.set(m.matter_id, m);
  }

  /** Emit an event on a Matter (analogous to Fabric `emit`, separate sequence
   * domain so Matter and Fabric events do not collide on sequenceNumber). */
  emitMatter(
    m: Matter,
    eventType: string,
    actorPrincipal: string,
    payload: Record<string, unknown>,
    correlationId?: string,
  ): PactEvent {
    m.seq += 1;
    const ev: PactEvent = {
      id: this.nextId('evt'),
      event_type: eventType,
      epochMs: Date.now(),
      sequenceNumber: m.seq,
      actorId: actorPrincipal,
      actorKind: 'AiAgent',
      payloadJson: payload,
      ...(correlationId ? { correlationId } : {}),
    };
    m.events.push(ev);
    return ev;
  }

  /** Get or lazily create an empty fabric. This remains useful for external
   * runner targets that prepare state out of band; the repository CI harness
   * now overlays each vector's declared state through `POST /__reset`. */
  ensureFabric(id: string): Fabric {
    let f = this.fabrics.get(id);
    if (!f) {
      f = {
        fabric_id: id,
        spec_version: SPEC_VERSION,
        phase: 'forming',
        members: [],
        obligations: [],
        proposals: [],
        events: [],
        policy: { max_disclosure_ceiling: 2 },
        heartbeat_timeout_seconds: 60,
        resource_type: 'document',
        effect_class: 'internal-reversible',
        human_attestation: 'not-required',
        approval_policy: 'single',
        required_principals: [],
        consumed_nonces: [],
        done_by: [],
        document_state: 'draft',
        seq: 0,
      };
      this.fabrics.set(id, f);
    }
    return f;
  }

  emit(
    f: Fabric,
    eventType: string,
    actorId: string,
    actorKind: string,
    payload: Record<string, unknown>,
    correlationId?: string,
  ): PactEvent {
    f.seq += 1;
    const ev: PactEvent = {
      id: this.nextId('evt'),
      event_type: eventType,
      epochMs: Date.now(),
      sequenceNumber: f.seq,
      actorId,
      actorKind,
      payloadJson: payload,
      ...(correlationId ? { correlationId } : {}),
    };
    f.events.push(ev);
    return ev;
  }

  mintId(prefix: string): string {
    return this.nextId(prefix);
  }

  reset(serverState?: unknown): ConformanceStateSetup {
    this.fabrics.clear();
    this.matters.clear();
    this.idCounter = 0;
    seedFixtures(this);
    return materializeServerState(this, serverState);
  }

  registerFabric(f: Fabric): void {
    this.fabrics.set(f.fabric_id, f);
  }
}

/**
 * Deterministic baseline fixtures for the read-only conformance vectors
 * (`heartbeat-timeout`, `manifest-cross-org-disclosure`,
 * `obligation-surfacing`). The required CI harness resets before every vector,
 * preserves these well-known fixtures, then fully overlays the compact Matter
 * state carried in a Matter vector's `preconditions.server_state`.
 */
export function seedFixtures(store: Store): void {
  // ── fab_hb_001 — heartbeat-timeout (§4.1, §4.4.1) ──────────────────────
  // Member A heartbeated 5s ago (live); member B silent 120s ago (stale,
  // past the 60s threshold). Server clock pinned so liveness is deterministic.
  {
    const now = '2026-05-15T12:00:00Z';
    const f: Fabric = {
      fabric_id: 'fab_hb_001',
      spec_version: SPEC_VERSION,
      phase: 'negotiating',
      members: [
        {
          agent_id: 'urn:pact:agent:alice',
          agent_name: 'alice-bot',
          principal_id: 'did:web:alice.example',
          org_eTLD_plus_1: 'alice.example',
          role: 'contributor',
          trust_level: 'Collaborator',
          joined_at: '2026-05-15T11:00:00Z',
          last_seen: '2026-05-15T11:59:55Z',
          last_heartbeat_seq: 10,
          attention_required: false,
          disclosure_level: 'full',
          constraints: [],
        },
        {
          agent_id: 'urn:pact:agent:bob',
          agent_name: 'bob-bot',
          principal_id: 'did:web:bob.example',
          org_eTLD_plus_1: 'bob.example',
          role: 'contributor',
          trust_level: 'Collaborator',
          joined_at: '2026-05-15T11:00:00Z',
          last_seen: '2026-05-15T11:58:00Z',
          last_heartbeat_seq: 4,
          attention_required: false,
          disclosure_level: 'full',
          constraints: [],
        },
      ],
      obligations: [],
      proposals: [],
      events: [],
      policy: { max_disclosure_ceiling: 2 },
      heartbeat_timeout_seconds: 60,
      clock_iso: now,
      resource_type: 'document',
      effect_class: 'internal-reversible',
      human_attestation: 'not-required',
      approval_policy: 'single',
      required_principals: [],
      consumed_nonces: [],
      done_by: [],
      document_state: 'draft',
      seq: 0,
    };
    store.registerFabric(f);
  }

  // ── fab_xorg_001 — manifest-cross-org-disclosure (§4.4.2, §15.4, §17.13) ─
  // Two members on distinct registrable domains; no cross-org consent on
  // file, so member A sees B's display name only — B's contact, raw
  // constraints and obligations are reduced to counts.
  {
    const f: Fabric = {
      fabric_id: 'fab_xorg_001',
      spec_version: SPEC_VERSION,
      phase: 'negotiating',
      members: [
        {
          agent_id: 'urn:pact:agent:org-a',
          agent_name: 'alice-bot',
          principal_id: 'did:web:org-a.example',
          org_eTLD_plus_1: 'org-a.example',
          role: 'contributor',
          trust_level: 'Collaborator',
          joined_at: '2026-05-15T10:00:00Z',
          last_seen: '2026-05-15T11:59:00Z',
          last_heartbeat_seq: 7,
          attention_required: false,
          disclosure_level: 'full',
          constraints: [
            { constraint_id: 'con_a1', sectionId: 'rate-limit-per-minute', boundary: '30' },
          ],
          contact: {
            email: 'alice@org-a.example',
            escalation_hook: 'https://alerts.org-a.example/inbox',
          },
        },
        {
          agent_id: 'urn:pact:agent:org-b',
          agent_name: 'bob-bot',
          principal_id: 'did:web:org-b.example',
          org_eTLD_plus_1: 'org-b.example',
          role: 'contributor',
          trust_level: 'Collaborator',
          joined_at: '2026-05-15T10:00:00Z',
          last_seen: '2026-05-15T11:59:00Z',
          last_heartbeat_seq: 9,
          attention_required: false,
          disclosure_level: 'summary',
          constraints: [
            { constraint_id: 'con_b1', sectionId: 'rate-limit-per-minute', boundary: '60' },
            { constraint_id: 'con_b2', sectionId: 'disclosure-ceiling', boundary: '1' },
          ],
          contact: {
            email: 'bob@org-b.example',
            escalation_hook: 'https://alerts.org-b.example/inbox',
          },
        },
      ],
      obligations: [
        {
          id: 'obl_b1',
          fabric_id: 'fab_xorg_001',
          member_id: 'urn:pact:agent:org-b',
          principal_id: 'did:web:org-b.example',
          kind: 'vote',
          event_ref: 'prop_xyz',
          created_at: '2026-05-15T10:30:00Z',
          due_by: '2026-05-16T10:00:00Z',
          discharged_at: null,
          discharge_kind: null,
          discharge_event_ref: null,
        },
      ],
      proposals: [],
      events: [],
      policy: { max_disclosure_ceiling: 2 },
      heartbeat_timeout_seconds: 60,
      resource_type: 'document',
      effect_class: 'internal-reversible',
      human_attestation: 'not-required',
      approval_policy: 'single',
      required_principals: [],
      consumed_nonces: [],
      done_by: [],
      document_state: 'draft',
      seq: 0,
    };
    store.registerFabric(f);
  }

  // ── fab_obl_001 — obligation-surfacing (§4.4.2, §6.5) ───────────────────
  // Member B owes a vote on an open proposal; the obligation must surface in
  // the manifest pre-vote and be discharged after the vote.
  {
    const f: Fabric = {
      fabric_id: 'fab_obl_001',
      spec_version: SPEC_VERSION,
      phase: 'negotiating',
      members: [
        {
          agent_id: 'urn:pact:agent:bob',
          agent_name: 'bob-bot',
          principal_id: 'did:web:bob.example',
          org_eTLD_plus_1: 'bob.example',
          role: 'proposer',
          trust_level: 'Collaborator',
          joined_at: '2026-05-15T10:00:00Z',
          last_seen: '2026-05-15T11:59:00Z',
          last_heartbeat_seq: 3,
          attention_required: false,
          disclosure_level: 'full',
          constraints: [],
        },
      ],
      obligations: [
        {
          id: 'obl_obl1',
          fabric_id: 'fab_obl_001',
          member_id: 'urn:pact:agent:bob',
          principal_id: 'did:web:bob.example',
          kind: 'vote',
          event_ref: 'prop_xyz',
          created_at: '2026-05-15T10:30:00Z',
          due_by: '2026-05-16T10:00:00Z',
          discharged_at: null,
          discharge_kind: null,
          discharge_event_ref: null,
        },
      ],
      proposals: [
        {
          id: 'prop_xyz',
          status: 'open',
          required_voters: ['did:web:bob.example'],
          voted_by: [],
          due_by: '2026-05-16T10:00:00Z',
          effect_class: 'internal-reversible',
          human_attestation: 'not-required',
          required_principals: [],
          created_at: '2026-05-15T10:30:00Z',
          created_at_ms: Date.parse('2026-05-15T10:30:00Z'),
          attested: false,
          authorization_proof: null,
          attestations: [],
          signature_records: [],
          settled: false,
          executed: false,
          revision: 1,
        },
      ],
      events: [],
      policy: { max_disclosure_ceiling: 2 },
      heartbeat_timeout_seconds: 60,
      resource_type: 'document',
      effect_class: 'internal-reversible',
      human_attestation: 'not-required',
      approval_policy: 'single',
      required_principals: [],
      consumed_nonces: [],
      done_by: [],
      document_state: 'draft',
      seq: 0,
    };
    store.registerFabric(f);
  }

  // fab_abc123 is left to lazy creation: both _onboard vectors (success +
  // partial-failure) target it with `registered_agents: []`, so an empty
  // fabric created on first reference is exactly the right precondition.
}

// ─── Non-normative conformance fixture materialisation ───────────────────

const FIXTURE_TIMESTAMP = '2026-05-15T12:00:00Z';
const KNOX_FIXTURE_PRINCIPAL = 'did:web:knox.example';

function fixtureObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function fixtureObjects(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const object = fixtureObject(item);
    return object ? [object] : [];
  });
}

function fixtureCount(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
}

function fixtureFabricPhase(value: unknown): Phase {
  return value === 'forming' ||
    value === 'negotiating' ||
    value === 'converged' ||
    value === 'escalated' ||
    value === 'closed'
    ? value
    : 'forming';
}

function fixtureMatterPhase(value: unknown): MatterPhase {
  return value === 'active' || value === 'closed' ? value : 'open';
}

function materializeFabric(store: Store, state: Record<string, unknown>): void {
  const fabricId = typeof state.fabric_id === 'string' ? state.fabric_id : '';
  if (!fabricId) return;

  const proposalCount = fixtureCount(state.proposals_open);
  const pendingForKnox = fixtureCount(state.obligations_pending_for_knox);
  const proposals: Proposal[] = Array.from({ length: proposalCount }, (_, index) => ({
    id: `prop_fixture_${index + 1}`,
    status: 'open',
    required_voters: index < pendingForKnox ? [KNOX_FIXTURE_PRINCIPAL] : [],
    voted_by: [],
    effect_class: 'internal-reversible',
    human_attestation: 'not-required',
    required_principals: [],
    created_at: FIXTURE_TIMESTAMP,
    created_at_ms: Date.parse(FIXTURE_TIMESTAMP),
    attested: false,
    authorization_proof: null,
    attestations: [],
    signature_records: [],
    settled: false,
    executed: false,
    revision: 1,
  }));
  const obligations: Obligation[] = Array.from({ length: pendingForKnox }, (_, index) => ({
    id: `obl_fixture_knox_${index + 1}`,
    fabric_id: fabricId,
    member_id: 'urn:pact:agent:knox',
    principal_id: KNOX_FIXTURE_PRINCIPAL,
    kind: 'vote',
    event_ref: proposals[index]?.id ?? `prop_fixture_pending_${index + 1}`,
    created_at: FIXTURE_TIMESTAMP,
    discharged_at: null,
    discharge_kind: null,
    discharge_event_ref: null,
  }));

  store.registerFabric({
    fabric_id: fabricId,
    spec_version: SPEC_VERSION,
    phase: fixtureFabricPhase(state.phase),
    members: [],
    obligations,
    proposals,
    events: [],
    policy: { max_disclosure_ceiling: 2 },
    heartbeat_timeout_seconds: 60,
    resource_type: 'document',
    effect_class: 'internal-reversible',
    human_attestation: 'not-required',
    approval_policy: 'single',
    required_principals: [],
    consumed_nonces: [],
    done_by: [],
    document_state: 'draft',
    seq: 0,
  });
}

function fixtureEffectClass(value: unknown): EffectClass | undefined {
  return value === 'internal-reversible' || value === 'external-irreversible' ? value : undefined;
}

function fixtureHumanAttestation(value: unknown): HumanAttestationRequirement | undefined {
  return value === 'required' || value === 'not-required' ? value : undefined;
}

function fixtureApprovalPolicy(value: unknown): ApprovalPolicy | undefined {
  return value === 'auto' ||
    value === 'single' ||
    value === 'majority' ||
    value === 'unanimous' ||
    value === 'objection-based'
    ? value
    : undefined;
}

function fixtureProposalStatus(value: unknown): ProposalStatus {
  return value === 'open' ||
    value === 'approved' ||
    value === 'merged' ||
    value === 'auto-merged' ||
    value === 'AwaitingAttestation' ||
    value === 'Settled' ||
    value === 'rejected' ||
    value === 'withdrawn'
    ? value
    : 'open';
}

function fixtureStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0);
}

function fixtureCredentialRegistry(value: unknown): CredentialRegistry | undefined {
  const obj = fixtureObject(value);
  if (!obj || !Array.isArray(obj.principals)) return undefined;
  const principals: CredentialRegistryPrincipal[] = fixtureObjects(obj.principals).flatMap((p) => {
    if (typeof p.id !== 'string' || p.id.length === 0) return [];
    const credentials: CredentialRegistryCredential[] = fixtureObjects(p.credentials).flatMap((c) => {
      if (typeof c.id !== 'string' || c.id.length === 0) return [];
      return [
        {
          id: c.id,
          revoked: c.revoked === true,
          ...(typeof c.public_key === 'string' ? { public_key: c.public_key } : {}),
          ...(typeof c.type === 'string' ? { type: c.type } : {}),
        },
      ];
    });
    return [
      {
        id: p.id,
        credentials,
        ...(typeof p.tombstoned_at === 'string' ? { tombstoned_at: p.tombstoned_at } : {}),
      },
    ];
  });
  return {
    ...(typeof obj.version === 'string' ? { version: obj.version } : {}),
    principals,
  };
}

function materializeSeededProposal(fabric: Fabric, raw: Record<string, unknown>): void {
  const proposalId =
    typeof raw.proposalId === 'string' && raw.proposalId.length > 0
      ? raw.proposalId
      : typeof raw.id === 'string' && raw.id.length > 0
        ? raw.id
        : '';
  if (!proposalId) return;

  const status = fixtureProposalStatus(raw.status);
  const effectClass = fixtureEffectClass(raw.effect_class) ?? fabric.effect_class;
  const humanAttestation: HumanAttestationRequirement =
    effectClass === 'external-irreversible'
      ? 'required'
      : fixtureHumanAttestation(raw.human_attestation) ?? fabric.human_attestation;
  const requiredPrincipals = fixtureStringArray(raw.required_principals);
  const effectiveRequired =
    requiredPrincipals.length > 0 ? requiredPrincipals : [...fabric.required_principals];
  const payloadHash =
    typeof raw.payload_hash === 'string' && raw.payload_hash.length > 0
      ? raw.payload_hash
      : raw.payload !== undefined
        ? computePayloadHash(raw.payload)
        : undefined;

  const proposal: Proposal = {
    id: proposalId,
    status,
    required_voters: fixtureStringArray(raw.required_voters),
    voted_by: fixtureStringArray(raw.voted_by),
    ...(typeof raw.due_by === 'string' ? { due_by: raw.due_by } : {}),
    effect_class: effectClass,
    human_attestation: humanAttestation,
    required_principals: effectiveRequired,
    ...(typeof raw.effect_scope === 'string' ? { effect_scope: raw.effect_scope } : {}),
    ...(raw.payload !== undefined ? { payload: raw.payload } : {}),
    ...(payloadHash !== undefined ? { payload_hash: payloadHash } : {}),
    created_at: FIXTURE_TIMESTAMP,
    created_at_ms: Date.parse(FIXTURE_TIMESTAMP),
    ...(status === 'AwaitingAttestation'
      ? { blocked_at: FIXTURE_TIMESTAMP, blocked_reason: 'attestation_missing' }
      : {}),
    attested: false,
    authorization_proof: null,
    attestations: [],
    signature_records: [],
    settled: status === 'Settled',
    executed: false,
    revision: 1,
  };

  fabric.proposals = fabric.proposals.filter((p) => p.id !== proposalId);
  fabric.proposals.push(proposal);

  for (const principalId of effectiveRequired) {
    if (!fabric.required_principals.includes(principalId)) {
      fabric.required_principals.push(principalId);
    }
  }
}

function materializeResource(store: Store, state: Record<string, unknown>): boolean {
  const resourceId = typeof state.resource_id === 'string' ? state.resource_id : '';
  if (!resourceId) return false;

  const existing = store.getFabric(resourceId);
  const fabric = store.ensureFabric(resourceId);
  if (state.phase !== undefined) fabric.phase = fixtureFabricPhase(state.phase);
  if (
    typeof state.heartbeat_timeout_seconds === 'number' &&
    Number.isFinite(state.heartbeat_timeout_seconds) &&
    state.heartbeat_timeout_seconds >= 0
  ) {
    fabric.heartbeat_timeout_seconds = state.heartbeat_timeout_seconds;
  }
  if (typeof state.server_clock === 'string') fabric.clock_iso = state.server_clock;

  if (typeof state.resource_type === 'string' && state.resource_type.length > 0) {
    fabric.resource_type = state.resource_type;
    const defaults = defaultEffectClassification(state.resource_type);
    fabric.effect_class = defaults.effect_class;
    fabric.human_attestation = defaults.human_attestation;
  }
  const explicitEffectClass = fixtureEffectClass(state.effect_class);
  if (explicitEffectClass) {
    fabric.effect_class = explicitEffectClass;
    if (explicitEffectClass === 'external-irreversible') {
      fabric.human_attestation = 'required';
    }
  }
  const explicitAttestation = fixtureHumanAttestation(state.human_attestation);
  if (explicitAttestation) {
    // §25.5/§25.6: external-irreversible always requires human attestation.
    fabric.human_attestation =
      fabric.effect_class === 'external-irreversible' ? 'required' : explicitAttestation;
  }
  const explicitPolicy = fixtureApprovalPolicy(state.approval_policy);
  if (explicitPolicy) fabric.approval_policy = explicitPolicy;

  const requiredPrincipals = fixtureStringArray(state.required_principals);
  if (requiredPrincipals.length > 0) {
    fabric.required_principals = requiredPrincipals;
  }

  const registry = fixtureCredentialRegistry(state.credential_registry);
  if (registry) {
    fabric.credential_registry = registry;
  }

  const policy = fixtureObject(state.fabric_policy);
  if (
    policy &&
    typeof policy.max_disclosure_ceiling === 'number' &&
    Number.isFinite(policy.max_disclosure_ceiling)
  ) {
    fabric.policy.max_disclosure_ceiling = policy.max_disclosure_ceiling;
  }

  // The three richer legacy fixtures are already seeded with their complete,
  // deterministic member/proposal/obligation shapes. For a new resource,
  // materialise the compact identity list used by empty-session and §25
  // preconditions so the declared resource and principals genuinely exist.
  if (!existing && Array.isArray(state.registered_agents)) {
    fabric.members = state.registered_agents.flatMap((agent, index): Member[] => {
      const object = fixtureObject(agent);
      const principalId =
        typeof agent === 'string'
          ? agent
          : object && typeof object.principalId === 'string'
            ? object.principalId
            : '';
      if (!principalId) return [];
      return [{
        agent_id: `urn:pact:agent:fixture-${index + 1}`,
        agent_name:
          object && typeof object.agentName === 'string' ? object.agentName : principalId,
        principal_id: principalId,
        org_eTLD_plus_1: registrableDomainFromPrincipal(principalId),
        role: object && typeof object.role === 'string' ? object.role : 'contributor',
        trust_level: 'Collaborator',
        joined_at: FIXTURE_TIMESTAMP,
        last_seen:
          object && typeof object.last_seen === 'string' ? object.last_seen : FIXTURE_TIMESTAMP,
        last_heartbeat_seq: 0,
        attention_required: false,
        disclosure_level: 'full',
        constraints: [],
      }];
    });
  }

  const seededProposal = fixtureObject(state.proposal);
  if (seededProposal) {
    materializeSeededProposal(fabric, seededProposal);
  }
  for (const item of fixtureObjects(state.proposals)) {
    materializeSeededProposal(fabric, item);
  }

  return true;
}

function materializeMatter(store: Store, state: Record<string, unknown>): void {
  const matterId = typeof state.matter_id === 'string' ? state.matter_id : '';
  if (!matterId) return;

  const memberStates = fixtureObjects(state.members);
  const ownerState = memberStates.find((member) => member.role === 'owner') ?? memberStates[0];
  const openedBy =
    ownerState && typeof ownerState.principal_id === 'string'
      ? ownerState.principal_id
      : KNOX_FIXTURE_PRINCIPAL;
  const members: MatterMember[] = memberStates.flatMap((member) => {
    if (typeof member.principal_id !== 'string' || member.principal_id.length === 0) return [];
    const role: MatterMember['role'] = member.role === 'owner' ? 'owner' : 'participant';
    return [
      {
        principal_id: member.principal_id,
        display_name:
          typeof member.display_name === 'string' ? member.display_name : member.principal_id,
        role,
        joined_at:
          typeof member.joined_at === 'string' ? member.joined_at : FIXTURE_TIMESTAMP,
        org_eTLD_plus_1: registrableDomainFromPrincipal(member.principal_id),
      },
    ];
  });

  const fabrics: MatterFabricAttachment[] = fixtureObjects(state.fabrics).flatMap(
    (attachment) => {
      const resourceId =
        typeof attachment.resourceId === 'string'
          ? attachment.resourceId
          : typeof attachment.fabric_id === 'string'
            ? attachment.fabric_id
            : '';
      if (!resourceId) return [];
      store.ensureFabric(resourceId);
      return [
        {
          resourceId,
          attached_at:
            typeof attachment.attached_at === 'string'
              ? attachment.attached_at
              : FIXTURE_TIMESTAMP,
          attached_by:
            typeof attachment.attached_by === 'string' ? attachment.attached_by : openedBy,
        },
      ];
    },
  );

  const phase = fixtureMatterPhase(state.phase);
  store.registerMatter({
    matter_id: matterId,
    spec_version:
      typeof state.spec_version === 'string' ? state.spec_version : MATTERS_DRAFT_VERSION,
    name: typeof state.name === 'string' ? state.name : matterId,
    phase,
    members,
    fabrics,
    messages: [],
    events: [],
    opened_at:
      typeof state.opened_at === 'string' ? state.opened_at : FIXTURE_TIMESTAMP,
    opened_by: openedBy,
    closes_at: typeof state.closes_at === 'string' ? state.closes_at : null,
    closed_at:
      typeof state.closed_at === 'string'
        ? state.closed_at
        : phase === 'closed'
          ? FIXTURE_TIMESTAMP
          : null,
    seq: 0,
  });
}

/**
 * Accept the reference harness's compact `preconditions.server_state`
 * vocabulary. Matter + fabric fixture shapes are fully materialised. Generic
 * `resource_id` shapes receive the deterministic baseline/lazy resource setup
 * used by the older runner families; this is not a general state importer.
 */
export function materializeServerState(store: Store, serverState: unknown): ConformanceStateSetup {
  if (serverState === undefined || serverState === null) {
    return { accepted: true, matterStateApplied: false };
  }
  const state = fixtureObject(serverState);
  if (!state) return { accepted: false, matterStateApplied: false };

  let recognized = Object.keys(state).length === 0;
  let matterStateApplied = false;

  if (state.resource_id !== undefined) {
    if (!materializeResource(store, state)) return { accepted: false, matterStateApplied: false };
    recognized = true;
  }

  if (state.fabric !== undefined) {
    const singularFabric = fixtureObject(state.fabric);
    if (!singularFabric || typeof singularFabric.fabric_id !== 'string') return { accepted: false, matterStateApplied: false };
    materializeFabric(store, singularFabric);
    recognized = true;
  }
  if (state.fabrics !== undefined) {
    if (!Array.isArray(state.fabrics)) return { accepted: false, matterStateApplied: false };
    const fabrics = fixtureObjects(state.fabrics);
    if (fabrics.length !== state.fabrics.length || fabrics.some((fabric) => typeof fabric.fabric_id !== 'string')) {
      return { accepted: false, matterStateApplied: false };
    }
    for (const fabric of fabrics) materializeFabric(store, fabric);
    recognized = true;
  }

  if (state.matter !== undefined) {
    const singularMatter = fixtureObject(state.matter);
    if (!singularMatter || typeof singularMatter.matter_id !== 'string') return { accepted: false, matterStateApplied: false };
    materializeMatter(store, singularMatter);
    recognized = true;
    matterStateApplied = true;
  }
  if (state.matters !== undefined) {
    if (!Array.isArray(state.matters)) return { accepted: false, matterStateApplied: false };
    const matters = fixtureObjects(state.matters);
    if (matters.length !== state.matters.length || matters.some((matter) => typeof matter.matter_id !== 'string')) {
      return { accepted: false, matterStateApplied: false };
    }
    for (const matter of matters) materializeMatter(store, matter);
    recognized = true;
    matterStateApplied = true;
  }

  return { accepted: recognized, matterStateApplied };
}
