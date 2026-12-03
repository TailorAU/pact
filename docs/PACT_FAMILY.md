# PACT family doctrine

PACT is the **protocol**. Implementations and adjacent products stay in their own repos.

This file is the family map HMAN and Tailor agents already link. It is **not** normative spec text. Normative rules live in `spec/vX.Y/SPECIFICATION.md`.

## What PACT is

Open, vendor-neutral consensus protocol for agents and humans on a shared resource (documents, transactions, knowledge claims, matters). Propose, constrain, object, escalate. Humans always win. Financial or irreversible effects **fail closed** until a human attests (`authorization_proof`, §17).

MCP is hands. A2A is voices. PACT is the shared table.

Spec & PACT Globe repo: this repository (GitHub is the front door; no marketing website). See [`docs/pact-stack-architecture.svg`](pact-stack-architecture.svg) and the clean-room PACT Globe RDX brief at [`docs/globe/FIRST-PRINCIPLES-BRIEF.md`](globe/FIRST-PRINCIPLES-BRIEF.md). Implementers: [`IMPLEMENTERS.md`](../IMPLEMENTERS.md).

## The 0D → 4D Stack + Strict Seam

![The PACT 0D → 4D Architecture](pact-stack-architecture.svg)

| Layer | Dim | Role | Owner |
|---|---|---|---|
| **PACT Globe** | 4D (`X, Y, Z, T`) | Neutral live 4D Earth + epistemic truth/consensus layer (legislation, standards, verified claims, universal axioms) + neutral Seam & `.HMAN` coordination plane | PACT (neutral · Open MIT) |
| **Loom** | 3D (Tenant) | One sovereign enterprise or one individual's `.HMAN` — isolated deployment cell, master lead, delegations, AI route | The Enterprise / The Person |
| **Fabric** | 2D (Domain) | One project, site, or standing function inside a Loom — optionally pinned on PACT Globe or jurisdiction-anchored | Tenant (inside Loom) |
| **Thread** | 1D (Workstream) | One sub-project or workstream inside a Fabric (living brief, thread agent, decision cards, history) | Tenant (inside Fabric) |
| **Strand** | 0D (Item) | One immutable evidence item on a Thread (document, twin, camera, model, decision record — never a participant) | Tenant (inside Thread) |
| **Seam** | 1D (Bridge) | Explicit mutual PACT mandate linking **two Fabrics** across different Looms (strict `Fabric ↔ Fabric`, never `Fabric ↔` whole Loom or admin backdoor) | PACT (mutual) |

## What PACT is not

| Not this | That lives here |
|---|---|
| A private enterprise Loom / workspace database | Sovereign Loom engines (e.g. Tailor Engine, external implementers) |
| A payment rail or books product | AINK (external books/payments product) |
| A managed sovereign routing, gateway, or capacity exchange | SOVRGN (`www.sovrgn.ai`, `api.sovrgn.ai`) |
| A human signup / public handle registry | Nothing public. Local `.HMAN` enrol only (see below) |
| A Tailor product module | Tailor *implements* PACT; it does not own the protocol |

Do not store private enterprise Loom/Fabric records, real customer names, secrets, or cloud IDs in this repository. Do not write implementer-only assumptions into normative spec text (`spec/**`).

## Reference implementation of §17 / §18

**`.HMAN`** ([`Tailor-AUS/Human-Managed-Access-Network`](https://github.com/Tailor-AUS/Human-Managed-Access-Network)) is the MIT reference implementation of the Human Authorization Layer and attestation formats.

- Deliberately a **separate artifact**. Not merged into PACT.
- Registration is **local voice enrolment** on the member’s machine (`~/.hman/`). There is no public `register .hman` door and no handle namespace in this spec.
- How to enrol: [HMAN `docs/REGISTRATION.md`](https://github.com/Tailor-AUS/Human-Managed-Access-Network/blob/main/docs/REGISTRATION.md).

HMAN-co-designed surfaces (today: §18.3 `voice-biometric` crypto) land here only via reviewed spec change, per `AGENTS.md`.

## Adjacent products that *speak* PACT

PACT Globe is the neutral 4D public open-graph and Seam surface moving into this repo; the adjacent products below consume or implement PACT for their domain and are not PACT.

| Product | Job | PACT use |
|---|---|---|
| **PACT Globe** | Neutral 4D public Earth, epistemic truth/consensus layer & Seam verification plane (moving into `TailorAU/pact` under 6-stage clean-room RDX; legacy prototype frozen live until Stage 6) | Native public open-graph & Seam surface (`fact`, legislation, standards, verified claims, v2.3 Core) |
| **Tailor (Loom Engine)** | Sovereign 3D Loom cells, 2D Fabrics, 1D Threads & 0D Strands | Reference tenant workspace impl (`document`, `fact`, `Fabric ↔ Fabric` Seams via `IPactClient`) |
| **AINK** | Ask for / record / settle money | `transaction` resource (design). Pay-asks are AINK, not PACT-the-product |
| **SOVRGN** | Managed sovereign routing, API gateway, and capacity exchange | Commercial service (`www.sovrgn.ai`, `api.sovrgn.ai`). Does **not** enrol humans (`sovrgn.ai/hman` is 404) |

Product-side map (Tailor monorepo): [`docs/architecture/AINK_PACT_SOVRGN_HMAN.md`](https://github.com/TailorAU/tailor-app/blob/main/docs/architecture/AINK_PACT_SOVRGN_HMAN.md).

## Agent rule

If a human asks “how do I register `.hman`?” — point them at local HMAN enrolment. Do not invent a PACT or Sovrgn signup. If they ask someone to pay — that is AINK, fail-closed in PACT until a human attests, and AINK does not itself click the bank.
