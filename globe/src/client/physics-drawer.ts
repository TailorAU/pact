/**
 * Strict-CSP (pure DOM node construction, zero raw HTML injection) First-Principles Physics Provenance Panel for PACT Globe (4D).
 *
 * Shared cleanly between:
 *  - `/map` & `/globe` existing Axioms drawer (`#hud-axioms-drawer`) — ZERO new top-bar tab!
 *  - `mountPactGlobe` SDK `openPhysicsInspector(opts?)` on-demand drawer.
 *
 * Renders:
 *  1. Live Counterfactual Stress-Test Sandbox (`Wind Gust`, `Ambient T`, `Fault Current`, `Soil rho`)
 *     calling `POST /api/globe/physics/verify` with real-time `PROVED` / `REJECTED` inequality badges
 *     and mandatory `RPEQ / CPEng Sign-Off Required` + `Execution Not Authorised` guardrails.
 *  2. Compact Conservation Ledger rollup card from `GET /api/globe/physics/ledger`.
 *  3. Standards-to-Physics Overlay from `GET /api/globe/physics/standards` showing underlying physical
 *     laws, Lean 4 theorem IDs, empirical safety factors, explicit unmodelled failure modes, and
 *     mandatory `RPEQ / CPEng Sign-Off Required` badges.
 *  4. Machine-checked Lean 4.36 `PactPhysics` theorem suite (42 verified manifest / 74 audited
 *     theorems across CODATA, 118 Elements, Materials, Mass, Thermo, Mechanics, ElectroMag, Geometry4D)
 *     alongside `PactSolarPhysics` (39 verified theorems).
 */
import {
  buildLeanProofSuiteManifest,
  type LeanProofSuiteManifest,
  type PactPhysicsDomain,
  type PactPhysicsSuiteManifest,
  type PactPhysicsTheoremEntry,
} from "../slices/solar/lean-proofs-manifest.js";
import type {
  ConservationLedgerResponse,
  CounterfactualParameters,
  FluxOverlaySpec,
  PhysicsAssetClass,
  PhysicsCounterfactualResponse,
  PhysicsInspectorOptions,
  PhysicsProofReceipt,
  PhysicsResolveResponse,
  SatVolumeSpec,
  SeamDemoScenario,
  SeamProofCheckKind,
  SeamProofReceipt,
  StandardsPhysicsResponse,
} from "./fabric-overlay-types.js";
import {
  fetchOrEvaluateConservationLedger,
  fetchPhysicsBoundary,
  fetchStandardsPhysics,
  PHYSICS_PROOF_EVALUATOR_ID,
  postPhysicsCounterfactual,
  postSeamProof,
} from "./physics-client.js";
import {
  executeConfidentialSeamDemo,
  SYNTHETIC_FABRIC_A_LABEL,
  SYNTHETIC_FABRIC_B_LABEL,
  SYNTHETIC_SEAM_DEMO_LOCATION,
} from "./physics-seam-demo.js";

export interface CounterfactualSliderDefaults {
  readonly assetClass: PhysicsAssetClass;
  readonly windGustMs: number;
  readonly ambientTempC: number;
  readonly faultCurrentKa: number;
  readonly soilResistivityOhmM: number;
}

export const DEFAULT_COUNTERFACTUAL_SLIDERS: CounterfactualSliderDefaults = {
  assetClass: "substation",
  windGustMs: 42,
  ambientTempC: 34,
  faultCurrentKa: 6,
  soilResistivityOhmM: 80,
};

export const PACT_PHYSICS_AUDITED_THEOREM_COUNT = 74;

const PACT_PHYSICS_DOMAIN_SECTIONS: readonly { readonly domain: PactPhysicsDomain; readonly label: string }[] = [
  { domain: "codata", label: "CODATA 2022 Exact Constants (11)" },
  { domain: "elements", label: "118 IUPAC Chemical Elements" },
  { domain: "materials", label: "Certified Materials & Dielectrics (19)" },
  { domain: "mass", label: "Mass & Stoichiometric Conservation" },
  { domain: "thermo", label: "Thermodynamics (1st/2nd Law, Carnot, Stefan-Boltzmann)" },
  { domain: "mechanics", label: "Mechanics (Euler Buckling, Von Mises, Rankine)" },
  { domain: "electromag", label: "Electromagnetism (1/V² Joule Loss, IEEE 80 EPR)" },
  { domain: "geometry4d", label: "4D Geometry (3D SAT & Temporal Windows)" },
];

const ASSET_CLASS_OPTIONS: readonly { readonly value: PhysicsAssetClass; readonly label: string }[] = [
  { value: "substation", label: "HV Substation" },
  { value: "data_center", label: "Data Centre" },
  { value: "solar_bess", label: "Solar + BESS" },
  { value: "transmission_line", label: "Transmission Line" },
  { value: "industrial_plant", label: "Industrial Plant" },
  { value: "water_pump_station", label: "Water Pump Station" },
  { value: "generic", label: "Generic Infrastructure" },
];

function createEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function formatApprox(val: number): string {
  if (!Number.isFinite(val)) return "—";
  const abs = Math.abs(val);
  if (abs >= 1000) return Math.round(val).toLocaleString("en-AU");
  if (abs >= 10) return val.toFixed(1);
  if (abs >= 0.1) return val.toFixed(3);
  return val.toFixed(5);
}

const SEAM_CHECK_LABELS: Readonly<Record<SeamProofCheckKind, string>> = {
  sat_3d_clash: "3D SAT Fence Clash",
  epr_step_touch: "IEEE 80 EPR Step/Touch",
  stormwater_containment: "AS 1940 Stormwater Bund",
  noise_contour: "ISO 9613-2 Noise Contour",
  thermal_plume: "Thermal Plume ΔT",
  radiant_heat_flux: "Stefan-Boltzmann Radiant Flux",
};

function truncateDigest(digest: string | undefined): string {
  if (!digest) return "—";
  if (digest.length <= 24) return digest;
  return `${digest.slice(0, 18)}…${digest.slice(-6)}`;
}

function formatIntervalCompact(loApprox: number, hiApprox: number): string {
  if (Math.abs(hiApprox - loApprox) < 1e-6) {
    return formatApprox(loApprox);
  }
  return `[${formatApprox(loApprox)}, ${formatApprox(hiApprox)}]`;
}

/**
 * Builds the `PactPhysics` Lean 4.36 verified theorem suite section (42 manifest / 74 audited theorems).
 */
export function buildPactPhysicsProofsSection(suite: PactPhysicsSuiteManifest): HTMLElement {
  const section = createEl("section", "pg-proofs-section pg-pact-physics-section");
  section.id = "pg-pact-physics-proofs-section";
  section.dataset["physicsSection"] = "proofs";
  section.setAttribute("aria-label", "Machine-checked Lean 4.36 PactPhysics matter and energy proofs");

  const headRow = createEl("div", "pg-proofs-head");
  headRow.append(createEl("strong", "pg-proofs-heading", "PactPhysics · Universal Matter & Energy Kernel"));
  const badge = createEl(
    "span",
    "pg-badge pg-badge-lean",
    `Lean 4.36 · ${suite.verifiedTheorems} Manifest / ${PACT_PHYSICS_AUDITED_THEOREM_COUNT} Audited · ${suite.sorryCount} sorry`,
  );
  badge.id = "pg-pact-physics-verified-badge";
  headRow.append(badge);

  const kernelMeta = createEl(
    "div",
    "pg-meta-row pg-proofs-meta",
    `${suite.codataConstantCount} CODATA constants · ${suite.elementCount} IUPAC elements · ${suite.certifiedMaterialCount} certified materials · ${suite.conservationModules.join(", ")}`,
  );
  section.append(headRow, kernelMeta);

  const byDomain = new Map<PactPhysicsDomain, PactPhysicsTheoremEntry[]>();
  for (const thm of suite.theorems) {
    const list = byDomain.get(thm.domain);
    if (list) list.push(thm);
    else byDomain.set(thm.domain, [thm]);
  }

  for (const grp of PACT_PHYSICS_DOMAIN_SECTIONS) {
    const items = byDomain.get(grp.domain) ?? [];
    if (items.length === 0) continue;

    const details = document.createElement("details");
    details.className = "pg-proof-group";
    details.dataset["physicsProofDomain"] = grp.domain;
    if (grp.domain === "electromag" || grp.domain === "geometry4d") {
      details.open = true;
    }

    const summary = document.createElement("summary");
    summary.className = "pg-proof-summary";
    summary.append(
      createEl("span", undefined, grp.label),
      createEl("span", "pg-badge pg-badge-lean-count", `${items.length}/${items.length}`),
    );
    details.append(summary);

    const list = createEl("ul", "pg-proof-list");
    for (const thm of items) {
      const li = createEl("li", "pg-proof-item");
      const topLine = createEl("div", "pg-proof-item-head");
      topLine.append(
        createEl("span", "pg-proof-check", "✓"),
        createEl("code", "pg-proof-name", thm.theoremName),
      );
      const stmt = createEl("p", "pg-proof-statement", thm.physicalLawStatement);
      const srcPath = createEl(
        "div",
        "pg-proof-path",
        `${thm.module} · ${thm.leanFilePath.replace(/^globe\/proofs\//, "")}`,
      );
      li.append(topLine, stmt, srcPath);
      list.append(li);
    }
    details.append(list);
    section.append(details);
  }

  return section;
}

export interface PhysicsProvenancePanelController {
  readonly element: HTMLElement;
  hydrate(opts?: PhysicsInspectorOptions): void;
  dispose(): void;
}

export interface PhysicsProvenancePanelConfig {
  readonly apiBaseUrl?: string;
  readonly getLocation?: () => { readonly lat: number; readonly lon: number; readonly elevM?: number } | null;
  readonly includeProofsSuite?: boolean;
  readonly onApplySeamVisuals?: (visuals: {
    readonly satVolumes: readonly SatVolumeSpec[];
    readonly fluxOverlays: readonly FluxOverlaySpec[];
    readonly location: { readonly lat: number; readonly lon: number };
  }) => void;
  readonly onClearSeamVisuals?: () => void;
  readonly onFlyToSite?: (location: { readonly lat: number; readonly lon: number }) => void;
}

/**
 * Creates a live, strict-CSP Physics Provenance panel containing:
 *  - Counterfactual Stress-Test Sandbox (4 live sliders -> POST /api/globe/physics/verify)
 *  - Conservation Ledger Rollup Card (GET /api/globe/physics/ledger)
 *  - Standards-to-Physics Overlay with Unmodelled Failure Modes & RPEQ Sign-Off badge (GET /api/globe/physics/standards)
 *  - Optional Lean 4.36 PactPhysics & PactSolarPhysics proof catalog (for SDK inspector drawer)
 */
export function createPhysicsProvenancePanel(
  cfg: PhysicsProvenancePanelConfig = {},
): PhysicsProvenancePanelController {
  const root = createEl("div", "pg-physics-provenance");
  root.dataset["physicsProvenance"] = "true";

  let disposed = false;
  let hydrated = false;
  let verifyAbort: AbortController | null = null;
  let seamAbort: AbortController | null = null;
  let resolveAbort: AbortController | null = null;
  let staticAbort: AbortController | null = null;
  let verifyTimer: number | null = null;
  let copyFeedbackTimer: number | null = null;
  let serverSupportsSeamLocation = false;
  let cachedManifestDigest: string | null = null;
  let lastSeamReceipt: SeamProofReceipt | null = null;

  let currentAssetClass: PhysicsAssetClass = DEFAULT_COUNTERFACTUAL_SLIDERS.assetClass;
  let currentWindGustMs = DEFAULT_COUNTERFACTUAL_SLIDERS.windGustMs;
  let currentAmbientTempC = DEFAULT_COUNTERFACTUAL_SLIDERS.ambientTempC;
  let currentFaultCurrentKa = DEFAULT_COUNTERFACTUAL_SLIDERS.faultCurrentKa;
  let currentSoilRhoOhmM = DEFAULT_COUNTERFACTUAL_SLIDERS.soilResistivityOhmM;
  let extraParams: CounterfactualParameters = {};
  let overrideLocation: { readonly lat: number; readonly lon: number; readonly elevM?: number } | null = null;

  // --- 0. End-to-End Confidential Boundary Seam Proof (RFC #133) ---
  const seamSec = createEl("section", "pg-physics-card pg-physics-seam-card");
  seamSec.id = "pg-physics-seam-section";
  seamSec.dataset["physicsSection"] = "seam";
  seamSec.setAttribute("aria-label", "Confidential boundary seam proof across two Fabrics");

  const seamHead = createEl("div", "pg-proofs-head");
  seamHead.append(createEl("strong", "pg-proofs-heading", "Confidential Boundary Seam Proof (RFC #133)"));
  const seamVerdictBadge = createEl("span", "pg-badge pg-badge-physics-pending", "READY");
  seamVerdictBadge.id = "pg-seam-verdict-badge";
  seamVerdictBadge.dataset["verdict"] = "READY";
  seamHead.append(seamVerdictBadge);

  const seamPrivacyNote = createEl(
    "div",
    "pg-seam-privacy-note",
    `${SYNTHETIC_FABRIC_A_LABEL} ↔ ${SYNTHETIC_FABRIC_B_LABEL} · Proprietary interiors kept local · Boundary envelopes only`,
  );

  const seamActionsRow = createEl("div", "pg-seam-actions");
  const btnSeamClear = createEl("button", "pg-btn pg-btn-compact pg-seam-btn", "Fence-Line Clear (2 Fabrics)");
  btnSeamClear.type = "button";
  btnSeamClear.id = "pg-seam-demo-clear-btn";
  btnSeamClear.dataset["seamAction"] = "clear";

  const btnSeamPerturb = createEl("button", "pg-btn pg-btn-compact pg-seam-btn", "Perturb Fence (-8 m / +12 kA)");
  btnSeamPerturb.type = "button";
  btnSeamPerturb.id = "pg-seam-demo-perturb-btn";
  btnSeamPerturb.dataset["seamAction"] = "perturbed";

  const btnSeamReset = createEl("button", "pg-btn pg-btn-compact pg-seam-btn-reset", "Clear Visuals");
  btnSeamReset.type = "button";
  btnSeamReset.id = "pg-seam-demo-reset-btn";
  btnSeamReset.dataset["seamAction"] = "clear-visuals";
  seamActionsRow.append(btnSeamClear, btnSeamPerturb, btnSeamReset);

  const seamHonestyBox = createEl("div", "pg-physics-honesty-box");
  seamHonestyBox.id = "pg-seam-receipt-provenance";
  const seamHonestyEval = createEl(
    "code",
    "pg-physics-honesty-line",
    `evaluator: ${PHYSICS_PROOF_EVALUATOR_ID}`,
  );
  const seamHonestyDigest = createEl(
    "div",
    "pg-physics-honesty-meta",
    "exposes_interior_design: false · authorises_execution: false",
  );
  const seamReceiptBar = createEl("div", "pg-seam-receipt-bar");
  const seamDigestTag = createEl("code", "pg-physics-honesty-digest", "Run a scenario to evaluate 6 fence-line laws");
  const btnCopyReceipt = createEl("button", "pg-btn pg-btn-compact pg-seam-copy-btn", "Copy Receipt JSON");
  btnCopyReceipt.type = "button";
  btnCopyReceipt.id = "pg-seam-copy-receipt-btn";
  btnCopyReceipt.disabled = true;
  seamReceiptBar.append(seamDigestTag, btnCopyReceipt);
  seamHonestyBox.append(seamHonestyEval, seamHonestyDigest, seamReceiptBar);

  const seamChecksList = createEl("div", "pg-physics-checks-list");
  seamChecksList.id = "pg-seam-checks-list";

  seamSec.append(seamHead, seamPrivacyNote, seamActionsRow, seamHonestyBox, seamChecksList);

  // --- 1. Live Counterfactual Stress-Test Sandbox ---
  const sandboxSec = createEl("section", "pg-physics-card pg-physics-sandbox");
  sandboxSec.id = "pg-physics-counterfactual-section";
  sandboxSec.dataset["physicsSection"] = "counterfactual";
  sandboxSec.setAttribute("aria-label", "Counterfactual physics stress-test sandbox");

  const sandboxHead = createEl("div", "pg-proofs-head");
  sandboxHead.append(createEl("strong", "pg-proofs-heading", "Counterfactual Stress-Test"));
  const verdictBadge = createEl("span", "pg-badge pg-badge-physics-pending", "VERIFYING…");
  verdictBadge.id = "pg-physics-verdict-badge";
  verdictBadge.dataset["verdict"] = "PENDING";
  sandboxHead.append(verdictBadge);

  const statutoryBanner = createEl(
    "div",
    "pg-physics-statutory-banner",
    "RPEQ / CPEng Sign-Off Required · Execution Not Authorised (PACT v2.3 §25.6)",
  );
  statutoryBanner.dataset["statutorySignoff"] = "true";

  const assetRow = createEl("label", "pg-physics-select-row");
  assetRow.append(createEl("span", "pg-physics-slider-label", "Asset Class"));
  const assetSelect = document.createElement("select");
  assetSelect.className = "pg-select pg-physics-asset-select";
  assetSelect.id = "pg-physics-asset-select";
  assetSelect.setAttribute("aria-label", "Physics counterfactual asset class");
  for (const opt of ASSET_CLASS_OPTIONS) {
    const o = document.createElement("option");
    o.value = opt.value;
    o.textContent = opt.label;
    if (opt.value === currentAssetClass) o.selected = true;
    assetSelect.append(o);
  }
  assetRow.append(assetSelect);

  const slidersGrid = createEl("div", "pg-physics-sliders");

  function makeSlider(opts: {
    readonly id: string;
    readonly key: string;
    readonly label: string;
    readonly unit: string;
    readonly min: number;
    readonly max: number;
    readonly step: number;
    readonly initial: number;
    readonly onInput: (value: number) => void;
  }): { readonly input: HTMLInputElement; readonly readout: HTMLElement } {
    const wrap = createEl("div", "pg-physics-slider-item");
    const head = createEl("div", "pg-physics-slider-head");
    const labelEl = createEl("label", "pg-physics-slider-label", opts.label);
    labelEl.htmlFor = opts.id;
    const readout = createEl("span", "pg-physics-slider-val", `${opts.initial} ${opts.unit}`);
    head.append(labelEl, readout);

    const input = document.createElement("input");
    input.type = "range";
    input.id = opts.id;
    input.className = "pg-physics-range";
    input.min = String(opts.min);
    input.max = String(opts.max);
    input.step = String(opts.step);
    input.value = String(opts.initial);
    input.dataset["slider"] = opts.key;
    input.setAttribute("aria-label", `${opts.label} (${opts.unit})`);
    input.addEventListener("input", () => {
      const val = Number(input.value);
      readout.textContent = `${val} ${opts.unit}`;
      opts.onInput(val);
      scheduleVerify(45);
    });

    wrap.append(head, input);
    slidersGrid.append(wrap);
    return { input, readout };
  }

  const windSlider = makeSlider({
    id: "pg-physics-slider-wind",
    key: "windGustMs",
    label: "Wind Gust",
    unit: "m/s",
    min: 10,
    max: 120,
    step: 1,
    initial: currentWindGustMs,
    onInput: (v) => {
      currentWindGustMs = v;
    },
  });
  const tempSlider = makeSlider({
    id: "pg-physics-slider-temp",
    key: "ambientTempC",
    label: "Design Extreme T (0.4% / 50-yr ARI)",
    unit: "°C",
    min: 0,
    max: 65,
    step: 1,
    initial: currentAmbientTempC,
    onInput: (v) => {
      currentAmbientTempC = v;
    },
  });
  const faultSlider = makeSlider({
    id: "pg-physics-slider-fault",
    key: "faultCurrentKa",
    label: "Fault Current",
    unit: "kA",
    min: 1,
    max: 50,
    step: 1,
    initial: currentFaultCurrentKa,
    onInput: (v) => {
      currentFaultCurrentKa = v;
    },
  });
  const soilSlider = makeSlider({
    id: "pg-physics-slider-soil",
    key: "soilResistivityOhmM",
    label: "Soil ρ",
    unit: "Ω·m",
    min: 10,
    max: 400,
    step: 5,
    initial: currentSoilRhoOhmM,
    onInput: (v) => {
      currentSoilRhoOhmM = v;
    },
  });

  assetSelect.addEventListener("change", () => {
    currentAssetClass = assetSelect.value as PhysicsAssetClass;
    scheduleVerify(0);
  });

  const climateBasisRow = createEl("div", "pg-physics-climate-basis");
  climateBasisRow.id = "pg-physics-climate-basis";
  climateBasisRow.textContent = "Sizing basis: Design Extreme (0.4% / 50-yr ARI) — resolving site boundary…";

  const counterfactualHonestyRow = createEl("div", "pg-physics-honesty-box pg-physics-honesty-compact");
  counterfactualHonestyRow.id = "pg-physics-counterfactual-honesty";
  counterfactualHonestyRow.append(
    createEl("code", "pg-physics-honesty-line", `evaluator: ${PHYSICS_PROOF_EVALUATOR_ID}`),
  );
  const counterfactualDigestEl = createEl(
    "div",
    "pg-physics-honesty-meta",
    "oleanManifestDigest: pending · executionAuthorised: false",
  );
  counterfactualHonestyRow.append(counterfactualDigestEl);

  const checksList = createEl("div", "pg-physics-checks-list");
  checksList.id = "pg-physics-checks-list";
  const holdPointsRow = createEl("div", "pg-physics-holdpoints");
  holdPointsRow.id = "pg-physics-holdpoints";

  sandboxSec.append(
    sandboxHead,
    statutoryBanner,
    climateBasisRow,
    assetRow,
    slidersGrid,
    counterfactualHonestyRow,
    checksList,
    holdPointsRow,
  );

  // --- 2. Conservation Ledger Rollup Card ---
  const ledgerSec = createEl("section", "pg-physics-card pg-physics-ledger");
  ledgerSec.id = "pg-physics-ledger-section";
  ledgerSec.dataset["physicsSection"] = "ledger";
  ledgerSec.setAttribute("aria-label", "Conservation-checked mass and energy ledger");

  const ledgerHead = createEl("div", "pg-proofs-head");
  ledgerHead.append(createEl("strong", "pg-proofs-heading", "Conservation Ledger Rollup"));
  const ledgerBadge = createEl("span", "pg-badge pg-badge-physics-pending", "LOADING…");
  ledgerBadge.id = "pg-physics-ledger-badge";
  ledgerHead.append(ledgerBadge);
  const ledgerGrid = createEl("div", "pg-physics-ledger-grid");
  const ledgerFoot = createEl("div", "pg-meta-row pg-proofs-meta");
  ledgerSec.append(ledgerHead, ledgerGrid, ledgerFoot);

  // --- 3. Standards-to-Physics Overlay ---
  const standardsSec = createEl("section", "pg-physics-card pg-physics-standards");
  standardsSec.id = "pg-physics-standards-section";
  standardsSec.dataset["physicsSection"] = "standards";
  standardsSec.setAttribute("aria-label", "Standards-to-physics overlay and unmodelled failure modes");

  const standardsHead = createEl("div", "pg-proofs-head");
  standardsHead.append(createEl("strong", "pg-proofs-heading", "Standards-to-Physics Overlay"));
  const standardsRpeqBadge = createEl("span", "pg-badge pg-badge-rpeq", "RPEQ / CPEng Sign-Off Required");
  standardsHead.append(standardsRpeqBadge);
  const standardsList = createEl("div", "pg-physics-standards-list");
  standardsList.id = "pg-physics-standards-list";
  standardsSec.append(standardsHead, standardsList);

  root.append(seamSec, sandboxSec, ledgerSec, standardsSec);

  // Optional embedded proofs host (used by SDK `openPhysicsInspector`)
  let proofsHost: HTMLElement | null = null;
  if (cfg.includeProofsSuite) {
    proofsHost = createEl("div", "pg-physics-proofs-host");
    const fallbackManifest = buildLeanProofSuiteManifest();
    proofsHost.append(buildPactPhysicsProofsSection(fallbackManifest.pactPhysics));
    root.append(proofsHost);
  }

  function formatReceiptHonestySummary(receipt?: PhysicsProofReceipt, canonicalFallback?: string): string {
    if (receipt) {
      return `oleanManifest: ${truncateDigest(receipt.oleanManifestDigest)} · sourceBundle: ${truncateDigest(receipt.sourceBundleDigest)} · ${receipt.alg}/${receipt.keyTrustMode}`;
    }
    if (cachedManifestDigest && canonicalFallback) {
      return `oleanManifest: ${truncateDigest(cachedManifestDigest)} · canonical: ${truncateDigest(canonicalFallback)}`;
    }
    if (canonicalFallback) {
      return `canonical_digest: ${truncateDigest(canonicalFallback)}`;
    }
    if (cachedManifestDigest) {
      return `oleanManifestDigest: ${truncateDigest(cachedManifestDigest)} · executionAuthorised: false`;
    }
    return "oleanManifestDigest: verified-manifest · executionAuthorised: false";
  }

  function renderResolvedClimateBasis(res: PhysicsResolveResponse): void {
    const clim = res.intervals.climatologyDryBulbC ?? res.climatologyDryBulbC;
    const designExt = res.intervals.designExtremeDryBulbC ?? res.designExtremeDryBulbC;
    const designWb = res.intervals.designExtremeWetBulbC ?? res.designExtremeWetBulbC;
    if (res.sizingBasis || designExt || clim) {
      serverSupportsSeamLocation = true;
    }
    const parts: string[] = [];
    if (clim) {
      parts.push(`Climatology: ${formatIntervalCompact(clim.loApprox, clim.hiApprox)} °C`);
    }
    if (designExt) {
      parts.push(`Design Extreme (0.4% / 50-yr ARI): ${formatIntervalCompact(designExt.loApprox, designExt.hiApprox)} °C`);
    } else {
      parts.push(
        `Resolved Dry-Bulb: ${formatIntervalCompact(res.intervals.dryBulbC.loApprox, res.intervals.dryBulbC.hiApprox)} °C (0.4% / 50-yr ARI basis)`,
      );
    }
    if (designWb) {
      parts.push(`Wet-Bulb: ${formatIntervalCompact(designWb.loApprox, designWb.hiApprox)} °C`);
    }
    if (res.dataSources?.climate) {
      parts.push(`Source: ${res.dataSources.climate.provider} (${res.dataSources.climate.mode})`);
    }
    climateBasisRow.textContent = parts.join(" · ");
    climateBasisRow.dataset["sizingBasis"] = res.sizingBasis ?? "design-extreme-0.4pct-50yr-ari";
  }

  function renderSeamProofResult(receipt: SeamProofReceipt, scenario: SeamDemoScenario): void {
    lastSeamReceipt = receipt;
    if (receipt.proofReceipt) {
      serverSupportsSeamLocation = true;
    }

    const isClear = receipt.verdict === "no_impact_confirmed";
    const isImpact = receipt.verdict === "impact_identified";
    seamVerdictBadge.textContent = isClear
      ? "NO IMPACT CONFIRMED"
      : isImpact
        ? "IMPACT IDENTIFIED"
        : "UNCONFIRMED";
    seamVerdictBadge.className = isClear
      ? "pg-badge pg-badge-physics-proved"
      : isImpact
        ? "pg-badge pg-badge-physics-rejected"
        : "pg-badge pg-badge-physics-pending";
    seamVerdictBadge.dataset["verdict"] = receipt.verdict;
    seamSec.dataset["verdict"] = receipt.verdict;
    seamSec.dataset["scenario"] = scenario;

    btnSeamClear.classList.toggle("pg-btn-active", scenario === "clear");
    btnSeamPerturb.classList.toggle("pg-btn-active", scenario === "perturbed");

    const evaluatorId = receipt.proofReceipt?.evaluator ?? PHYSICS_PROOF_EVALUATOR_ID;
    seamHonestyEval.textContent = `evaluator: ${evaluatorId}`;
    seamHonestyDigest.textContent =
      `exposes_interior_design: ${String(receipt.exposes_interior_design)} · authorises_execution: ${String(receipt.authorises_execution)} · RPEQ / CPEng Sign-Off Required`;
    seamDigestTag.textContent = formatReceiptHonestySummary(receipt.proofReceipt, receipt.canonical_digest);
    btnCopyReceipt.disabled = false;
    btnCopyReceipt.textContent = "Copy Receipt JSON";

    seamChecksList.replaceChildren();
    for (const chk of receipt.checks) {
      const row = createEl(
        "div",
        chk.status === "PROVED" ? "pg-physics-check-row pg-check-proved" : "pg-physics-check-row pg-check-rejected",
      );
      row.dataset["seamCheck"] = chk.check;
      row.dataset["checkStatus"] = chk.status;

      const top = createEl("div", "pg-physics-check-top");
      top.append(
        createEl("span", "pg-physics-check-law", `${SEAM_CHECK_LABELS[chk.check] ?? chk.check} (${chk.check})`),
        createEl(
          "span",
          chk.status === "PROVED" ? "pg-badge pg-badge-physics-proved" : "pg-badge pg-badge-physics-rejected",
          chk.status,
        ),
      );
      const metrics = createEl(
        "div",
        "pg-physics-check-metrics",
        `LHS ${formatIntervalCompact(chk.lhsInterval.loApprox, chk.lhsInterval.hiApprox)} vs RHS ${formatIntervalCompact(chk.rhsInterval.loApprox, chk.rhsInterval.hiApprox)} ${chk.unit} · Margin ${formatIntervalCompact(chk.marginInterval.loApprox, chk.marginInterval.hiApprox)}`,
      );
      const thm = createEl("code", "pg-physics-theorem-id", chk.theoremId);
      row.append(top, metrics, thm);
      seamChecksList.append(row);
    }
  }

  async function runSeamDemoScenario(scenario: SeamDemoScenario): Promise<void> {
    if (disposed) return;
    seamAbort?.abort();
    const ctrl = new AbortController();
    seamAbort = ctrl;

    seamVerdictBadge.textContent = "VERIFYING…";
    seamVerdictBadge.className = "pg-badge pg-badge-physics-pending";
    seamVerdictBadge.dataset["verdict"] = "PENDING";
    btnSeamClear.classList.toggle("pg-btn-active", scenario === "clear");
    btnSeamPerturb.classList.toggle("pg-btn-active", scenario === "perturbed");

    try {
      const demoResult = await executeConfidentialSeamDemo(
        {
          postSeamProof: (req) => postSeamProof(cfg.apiBaseUrl, req, { signal: ctrl.signal }),
          setSatVolumes: (satVolumes) => {
            latestSeamSat = satVolumes;
            cfg.onApplySeamVisuals?.({
              satVolumes,
              fluxOverlays: latestSeamFlux,
              location: SYNTHETIC_SEAM_DEMO_LOCATION,
            });
          },
          setFluxOverlays: (fluxOverlays) => {
            latestSeamFlux = fluxOverlays;
            cfg.onApplySeamVisuals?.({
              satVolumes: latestSeamSat,
              fluxOverlays,
              location: SYNTHETIC_SEAM_DEMO_LOCATION,
            });
          },
          flyToSite: (loc) => {
            cfg.onFlyToSite?.(loc);
          },
        },
        {
          scenario,
          location: {
            lat: SYNTHETIC_SEAM_DEMO_LOCATION.lat,
            lon: SYNTHETIC_SEAM_DEMO_LOCATION.lon,
            elevM: SYNTHETIC_SEAM_DEMO_LOCATION.elevM,
          },
          includeLocationInRequest: serverSupportsSeamLocation,
          flyToSite: true,
        },
      );
      if (!disposed && !ctrl.signal.aborted) {
        renderSeamProofResult(demoResult.receipt, scenario);
      }
    } catch {
      if (!disposed && !ctrl.signal.aborted) {
        seamVerdictBadge.textContent = "OFFLINE";
        seamVerdictBadge.className = "pg-badge pg-badge-physics-pending";
      }
    }
  }

  let latestSeamSat: readonly SatVolumeSpec[] = [];
  let latestSeamFlux: readonly FluxOverlaySpec[] = [];

  btnSeamClear.addEventListener("click", () => {
    void runSeamDemoScenario("clear");
  });
  btnSeamPerturb.addEventListener("click", () => {
    void runSeamDemoScenario("perturbed");
  });
  btnSeamReset.addEventListener("click", () => {
    seamAbort?.abort();
    latestSeamSat = [];
    latestSeamFlux = [];
    lastSeamReceipt = null;
    btnSeamClear.classList.remove("pg-btn-active");
    btnSeamPerturb.classList.remove("pg-btn-active");
    seamVerdictBadge.textContent = "READY";
    seamVerdictBadge.className = "pg-badge pg-badge-physics-pending";
    seamVerdictBadge.dataset["verdict"] = "READY";
    delete seamSec.dataset["verdict"];
    delete seamSec.dataset["scenario"];
    seamDigestTag.textContent = "Visuals cleared · Run a scenario to evaluate 6 fence-line laws";
    btnCopyReceipt.disabled = true;
    btnCopyReceipt.textContent = "Copy Receipt JSON";
    seamChecksList.replaceChildren();
    cfg.onClearSeamVisuals?.();
  });

  btnCopyReceipt.addEventListener("click", () => {
    if (!lastSeamReceipt) return;
    const serialized = JSON.stringify(lastSeamReceipt, null, 2);
    const finishCopy = (label: string): void => {
      btnCopyReceipt.textContent = label;
      if (copyFeedbackTimer !== null && typeof window !== "undefined") {
        window.clearTimeout(copyFeedbackTimer);
      }
      if (typeof window !== "undefined") {
        copyFeedbackTimer = window.setTimeout(() => {
          copyFeedbackTimer = null;
          if (!disposed) {
            btnCopyReceipt.textContent = "Copy Receipt JSON";
          }
        }, 2000);
      }
    };
    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard
        .writeText(serialized)
        .then(() => finishCopy("Copied Receipt JSON ✓"))
        .catch(() => finishCopy("Copy Failed"));
    } else {
      finishCopy("Receipt Ready");
    }
  });

  function renderCounterfactualResult(res: PhysicsCounterfactualResponse): void {
    if (res.proofReceipt) {
      serverSupportsSeamLocation = true;
    }
    const isProved = res.verdict === "PROVED";
    verdictBadge.textContent = isProved ? "PROVED · ALL LAWS HOLD" : "REJECTED · VIOLATION";
    verdictBadge.className = isProved
      ? "pg-badge pg-badge-physics-proved"
      : "pg-badge pg-badge-physics-rejected";
    verdictBadge.dataset["verdict"] = res.verdict;
    sandboxSec.dataset["verdict"] = res.verdict;

    const evalLine = counterfactualHonestyRow.firstElementChild;
    if (evalLine) {
      evalLine.textContent = `evaluator: ${res.proofReceipt?.evaluator ?? PHYSICS_PROOF_EVALUATOR_ID}`;
    }
    counterfactualDigestEl.textContent = res.proofReceipt
      ? `${formatReceiptHonestySummary(res.proofReceipt)} · executionAuthorised: false`
      : formatReceiptHonestySummary(undefined);

    checksList.replaceChildren();
    for (const chk of res.checks) {
      const row = createEl(
        "div",
        chk.status === "PROVED" ? "pg-physics-check-row pg-check-proved" : "pg-physics-check-row pg-check-rejected",
      );
      row.dataset["checkId"] = chk.id;
      row.dataset["checkStatus"] = chk.status;

      const top = createEl("div", "pg-physics-check-top");
      top.append(
        createEl("span", "pg-physics-check-law", chk.law),
        createEl(
          "span",
          chk.status === "PROVED" ? "pg-badge pg-badge-physics-proved" : "pg-badge pg-badge-physics-rejected",
          chk.status,
        ),
      );

      const vals = createEl(
        "div",
        "pg-physics-check-metrics",
        `LHS ${formatIntervalCompact(chk.lhsInterval.loApprox, chk.lhsInterval.hiApprox)} vs RHS ${formatIntervalCompact(chk.rhsInterval.loApprox, chk.rhsInterval.hiApprox)} ${chk.unit} · Margin ${formatIntervalCompact(chk.margin.loApprox, chk.margin.hiApprox)}`,
      );
      const thmLine = createEl("code", "pg-physics-theorem-id", chk.theoremId);
      row.append(top, vals, thmLine);

      if (chk.unmodelledFailureModes.length > 0) {
        const ufm = createEl(
          "div",
          "pg-physics-unmodelled",
          `Unmodelled: ${chk.unmodelledFailureModes.join(" · ")}`,
        );
        row.append(ufm);
      }
      checksList.append(row);
    }

    holdPointsRow.replaceChildren();
    if (res.openHoldPoints.length > 0) {
      for (const hp of res.openHoldPoints) {
        const pill = createEl("span", "pg-badge pg-badge-holdpoint", `${hp.id}: ${hp.parameter}`);
        pill.title = `${hp.reason} (${hp.requiredVerification})`;
        holdPointsRow.append(pill);
      }
    }
  }

  function renderLedger(res: ConservationLedgerResponse): void {
    const ok = res.conservationStatus === "PROVED";
    ledgerBadge.textContent = ok ? `PROVED · ${res.assetCount} Assets` : `VIOLATED (${res.violations.length})`;
    ledgerBadge.className = ok ? "pg-badge pg-badge-physics-proved" : "pg-badge pg-badge-physics-rejected";
    ledgerSec.dataset["conservationStatus"] = res.conservationStatus;

    ledgerGrid.replaceChildren();
    const metrics: readonly (readonly [string, string])[] = [
      ["Copper / Steel", `${formatApprox(res.totals.tonnesCu)}t / ${formatApprox(res.totals.tonnesSteel)}t`],
      ["Al / Concrete", `${formatApprox(res.totals.tonnesAl)}t / ${formatApprox(res.totals.tonnesConcrete)}t`],
      ["Power In → Out", `${formatApprox(res.totals.totalPowerInMw)} → ${formatApprox(res.totals.totalPowerOutMw)} MW`],
      ["1st Law Loss", `${formatApprox(res.totals.totalLossMw)} MW`],
      ["Zero-Water Cooling", `${res.totals.zeroWaterCoolingAssets}/${res.assetCount} proved`],
      ["Embodied CO₂e", `${formatApprox(res.totals.embodiedCo2eTonnes)} t`],
    ];
    for (const [label, value] of metrics) {
      const cell = createEl("div", "pg-physics-metric");
      cell.append(createEl("span", "pg-physics-metric-label", label), createEl("strong", "pg-physics-metric-val", value));
      ledgerGrid.append(cell);
    }
    ledgerFoot.textContent = `Exact BigInt rational closure · ${res.theoremIds.length} Lean conservation theorems`;
  }

  function renderStandards(res: StandardsPhysicsResponse): void {
    standardsList.replaceChildren();
    for (let idx = 0; idx < res.bindings.length; idx += 1) {
      const b = res.bindings[idx]!;
      const details = document.createElement("details");
      details.className = "pg-proof-group pg-standard-card";
      details.dataset["standardCode"] = b.standardCode;
      if (idx < 2) {
        details.open = true;
      }

      const summary = document.createElement("summary");
      summary.className = "pg-proof-summary";
      const left = createEl("span", "pg-standard-title-wrap");
      left.append(
        createEl("strong", "pg-standard-code", b.standardCode),
        createEl("span", "pg-standard-jurisdiction", b.jurisdiction),
      );
      summary.append(left, createEl("span", "pg-badge pg-badge-rpeq-mini", "RPEQ / CPEng"));
      details.append(summary);

      const body = createEl("div", "pg-standard-body");
      body.append(
        createEl("div", "pg-standard-subtitle", b.title),
        createEl("div", "pg-standard-law", `${b.physicalLaw.name}`),
        createEl("code", "pg-physics-theorem-id", `${b.physicalLaw.equation} · ${b.physicalLaw.theoremId}`),
        createEl(
          "div",
          "pg-standard-fos",
          `Safety factor ${b.empiricalSafetyFactor.symbol}: ${formatIntervalCompact(b.empiricalSafetyFactor.envelope.loApprox, b.empiricalSafetyFactor.envelope.hiApprox)} — ${b.empiricalSafetyFactor.description}`,
        ),
      );

      const ufmWrap = createEl("div", "pg-standard-ufm");
      ufmWrap.append(createEl("strong", "pg-standard-ufm-label", "Unmodelled Failure Modes:"));
      const ufmList = createEl("ul", "pg-standard-ufm-list");
      for (const mode of b.unmodelledFailureModes) {
        ufmList.append(createEl("li", undefined, mode));
      }
      ufmWrap.append(ufmList);
      body.append(ufmWrap);

      body.append(createEl("div", "pg-standard-signoff", b.statutoryRole));
      details.append(body);
      standardsList.append(details);
    }
  }

  async function runCounterfactualVerify(): Promise<void> {
    if (disposed) return;
    verifyAbort?.abort();
    const ctrl = new AbortController();
    verifyAbort = ctrl;

    const loc = overrideLocation ?? cfg.getLocation?.() ?? null;
    try {
      const res = await postPhysicsCounterfactual(
        cfg.apiBaseUrl,
        {
          assetClass: currentAssetClass,
          ...(loc
            ? {
                location: {
                  lat: loc.lat,
                  lon: loc.lon,
                  ...(loc.elevM !== undefined ? { elevM: loc.elevM } : {}),
                },
              }
            : {}),
          parameters: {
            ...extraParams,
            windGustMs: currentWindGustMs,
            ambientTempC: currentAmbientTempC,
            faultCurrentKa: currentFaultCurrentKa,
            soilResistivityOhmM: currentSoilRhoOhmM,
          },
        },
        { signal: ctrl.signal },
      );
      if (!disposed && !ctrl.signal.aborted) {
        renderCounterfactualResult(res);
      }
    } catch {
      if (!disposed && !ctrl.signal.aborted) {
        verdictBadge.textContent = "OFFLINE";
        verdictBadge.className = "pg-badge pg-badge-physics-pending";
      }
    }
  }

  function scheduleVerify(delayMs: number): void {
    if (verifyTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(verifyTimer);
      verifyTimer = null;
    }
    if (delayMs <= 0 || typeof window === "undefined") {
      void runCounterfactualVerify();
    } else {
      verifyTimer = window.setTimeout(() => {
        verifyTimer = null;
        void runCounterfactualVerify();
      }, delayMs);
    }
  }

  async function hydrateStaticData(): Promise<void> {
    if (disposed) return;
    staticAbort?.abort();
    const ctrl = new AbortController();
    staticAbort = ctrl;

    const tasks: Promise<void>[] = [
      fetchStandardsPhysics(cfg.apiBaseUrl, undefined, { signal: ctrl.signal })
        .then((res) => {
          if (!disposed && !ctrl.signal.aborted) renderStandards(res);
        })
        .catch(() => {
          if (!disposed && !ctrl.signal.aborted && standardsList.childElementCount === 0) {
            standardsList.append(createEl("div", "pg-meta-row", "Standards overlay unavailable while offline."));
          }
        }),
      fetchOrEvaluateConservationLedger(cfg.apiBaseUrl, undefined, { signal: ctrl.signal })
        .then((res) => {
          if (!disposed && !ctrl.signal.aborted) renderLedger(res);
        })
        .catch(() => {
          if (!disposed && !ctrl.signal.aborted) {
            ledgerBadge.textContent = "OFFLINE";
          }
        }),
    ];

    const normBase = (cfg.apiBaseUrl ?? "").replace(/\/+$/, "");
    tasks.push(
      fetch(`${normBase}/api/globe/proofs`, { headers: { Accept: "application/json" }, signal: ctrl.signal })
        .then(async (r) => {
          if (!r.ok) return;
          const json = (await r.json()) as Partial<LeanProofSuiteManifest> & {
            readonly oleanManifestDigest?: string;
          };
          if (typeof json.oleanManifestDigest === "string" && json.oleanManifestDigest.length > 0) {
            cachedManifestDigest = json.oleanManifestDigest;
            serverSupportsSeamLocation = true;
          }
          if (json.pactPhysics && proofsHost && !disposed && !ctrl.signal.aborted) {
            proofsHost.replaceChildren(buildPactPhysicsProofsSection(json.pactPhysics));
          }
        })
        .catch(() => {}),
    );

    await Promise.all(tasks);
  }

  async function runClimateResolve(): Promise<void> {
    if (disposed) return;
    resolveAbort?.abort();
    const ctrl = new AbortController();
    resolveAbort = ctrl;
    const loc = overrideLocation ?? cfg.getLocation?.() ?? SYNTHETIC_SEAM_DEMO_LOCATION;
    try {
      const res = await fetchPhysicsBoundary(
        cfg.apiBaseUrl,
        {
          lat: loc.lat,
          lon: loc.lon,
          ...(loc.elevM !== undefined ? { elevM: loc.elevM } : {}),
        },
        { signal: ctrl.signal },
      );
      if (!disposed && !ctrl.signal.aborted) {
        renderResolvedClimateBasis(res);
      }
    } catch {
      if (!disposed && !ctrl.signal.aborted) {
        climateBasisRow.textContent = "Sizing basis: Design Extreme (0.4% / 50-yr ARI)";
      }
    }
  }

  function hydrate(opts?: PhysicsInspectorOptions): void {
    if (disposed) return;
    if (opts?.assetClass) {
      currentAssetClass = opts.assetClass;
      assetSelect.value = opts.assetClass;
    }
    if (opts?.lat !== undefined && opts?.lon !== undefined) {
      overrideLocation = {
        lat: opts.lat,
        lon: opts.lon,
        ...(opts.elevM !== undefined ? { elevM: opts.elevM } : {}),
      };
    }
    if (opts?.parameters) {
      extraParams = { ...opts.parameters };
      if (typeof opts.parameters.windGustMs === "number") {
        currentWindGustMs = opts.parameters.windGustMs;
        windSlider.input.value = String(currentWindGustMs);
        windSlider.readout.textContent = `${currentWindGustMs} m/s`;
      }
      if (typeof opts.parameters.ambientTempC === "number") {
        currentAmbientTempC = opts.parameters.ambientTempC;
        tempSlider.input.value = String(currentAmbientTempC);
        tempSlider.readout.textContent = `${currentAmbientTempC} °C`;
      }
      if (typeof opts.parameters.faultCurrentKa === "number") {
        currentFaultCurrentKa = opts.parameters.faultCurrentKa;
        faultSlider.input.value = String(currentFaultCurrentKa);
        faultSlider.readout.textContent = `${currentFaultCurrentKa} kA`;
      }
      if (typeof opts.parameters.soilResistivityOhmM === "number") {
        currentSoilRhoOhmM = opts.parameters.soilResistivityOhmM;
        soilSlider.input.value = String(currentSoilRhoOhmM);
        soilSlider.readout.textContent = `${currentSoilRhoOhmM} Ω·m`;
      }
    }
    if (!hydrated) {
      hydrated = true;
      void hydrateStaticData();
    }
    void runClimateResolve();
    void runCounterfactualVerify();
    if (opts?.section) {
      const target = root.querySelector(`[data-physics-section="${opts.section}"]`);
      if (target instanceof HTMLElement && typeof target.scrollIntoView === "function") {
        target.scrollIntoView({ block: "start", behavior: "smooth" });
      }
    }
  }

  function dispose(): void {
    disposed = true;
    verifyAbort?.abort();
    seamAbort?.abort();
    resolveAbort?.abort();
    staticAbort?.abort();
    if (verifyTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(verifyTimer);
      verifyTimer = null;
    }
    if (copyFeedbackTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(copyFeedbackTimer);
      copyFeedbackTimer = null;
    }
  }

  return { element: root, hydrate, dispose };
}
