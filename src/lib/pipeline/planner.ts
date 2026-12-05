import { CAPABILITY_MATRIX, STAGE_ORDER, effectiveSpec, eligibleVendors, isEligible, type StageId } from "@/config/capabilities";
import { MODELS, type Vendor } from "@/config/models";
import { sha } from "./compiler";
import { directionEntriesFor, effectiveMode } from "./direction";
import { STAGES } from "./stages";
import type { CreativeDirection, PipelineMode, PipelineSpec } from "./types";

export interface PlanContext {
  promptVersions: Record<string, number>; // stage -> version
  styleVersion: number;
  briefHash: string;
  /** per image stage: hash of the brief's uploads for that stage (absent when there are none) */
  assetKeys?: Partial<Record<StageId, string>>;
  /** mode per pipeline, parallel to the specs array (default creative) */
  modes?: PipelineMode[];
  /** the brief's creative direction, used by directed pipelines */
  direction?: CreativeDirection;
  /** stage mode: nodes have no deps and read the frozen golden upstream */
  golden?: boolean;
  /** keys that already succeeded in earlier runs and can be reused */
  cachedKeys?: Set<string>;
  assumedShots?: number;
  totalDurationSec?: number;
}

export interface PlannedNode {
  key: string;
  stage: StageId;
  vendor: Vendor;
  model: string;
  promptVersion: number;
  /** effective mode: directed only when this stage receives non-empty direction */
  mode: PipelineMode;
  deps: string[]; // node keys
  reused: boolean;
  estCostUsd: number;
  estSeconds: number;
  estCalls: number;
}

export interface PlannedPipeline {
  spec: PipelineSpec;
  mode: PipelineMode;
  label: string;
  nodeKeys: Partial<Record<StageId, string>>;
}

export interface Plan {
  nodes: PlannedNode[];
  pipelines: PlannedPipeline[];
  totals: {
    pipelines: number;
    nodesTotal: number;
    nodesUnique: number;
    nodesReused: number;
    nodesDeduped: number;
    uniqueCalls: number;
    estCostUsd: number;
    estSeconds: number;
  };
}

export class PlanError extends Error {}

export function pipelineLabel(spec: PipelineSpec, vendorLabel: (v: Vendor) => string): string {
  const parts: string[] = [];
  const text = ["script", "character", "scene", "actions", "lighting", "camera"] as StageId[];
  const textVendors = text.map((s) => spec[s]).filter(Boolean) as Vendor[];
  const uniqueText = [...new Set(textVendors)];
  if (uniqueText.length === 1) parts.push(`${vendorLabel(uniqueText[0])} text`);
  else if (spec.script) parts.push(`${vendorLabel(spec.script)} script`, ...(uniqueText.length > 1 ? ["mixed text"] : []));
  if (spec.characterImage || spec.keyframes) {
    const v = spec.keyframes ?? spec.characterImage!;
    parts.push(`${vendorLabel(v)} image`);
  }
  if (spec.video) parts.push(`${vendorLabel(spec.video)} video`);
  return parts.join(" → ");
}

/** Throws if a vendor is assigned to a stage the capability matrix forbids. */
export function validateSpec(spec: PipelineSpec, mode: "pipeline" | "stage" = "pipeline") {
  for (const [stage, vendor] of Object.entries(spec) as [StageId, Vendor][]) {
    if (!CAPABILITY_MATRIX[stage]) throw new PlanError(`Unknown stage ${stage}`);
    if (!isEligible(stage, vendor)) throw new PlanError(`${vendor} is not eligible for stage ${stage} (N/A — not production-fit)`);
  }
  if (mode === "pipeline") {
    for (const stage of Object.keys(spec) as StageId[]) {
      for (const dep of STAGES[stage].deps) {
        if (!spec[dep]) throw new PlanError(`Stage ${stage} needs stage ${dep} to be assigned a vendor`);
      }
    }
    if (!spec.script) throw new PlanError("A pipeline needs at least a script stage");
  }
}

/** Cast size assumed for estimates before the Character stage has run (1 to 3 people). */
const ASSUMED_CAST = 2;
/** Number of distinct locations assumed for estimates before the Scene stage has run. */
const ASSUMED_LOCATIONS = 2;

function estimateNode(stage: StageId, vendor: Vendor, shots: number, totalSec: number) {
  const m = MODELS[vendor];
  const idx = STAGE_ORDER.indexOf(stage);
  if (stage === "characterImage")
    return { cost: (m.image?.pricing.perImage ?? 0) * ASSUMED_CAST, secs: 20, calls: ASSUMED_CAST }; // one sheet per cast member
  if (stage === "productImage") return { cost: m.image?.pricing.perImage ?? 0, secs: 20, calls: 1 };
  if (stage === "locationImage") return { cost: (m.image?.pricing.perImage ?? 0) * ASSUMED_LOCATIONS, secs: 20, calls: ASSUMED_LOCATIONS };
  if (stage === "shotSetting") return { cost: (m.image?.pricing.perImage ?? 0) * shots, secs: 15 * Math.ceil(shots / 3), calls: shots };
  if (stage === "keyframes") return { cost: (m.image?.pricing.perImage ?? 0) * shots, secs: 15 * Math.ceil(shots / 3), calls: shots };
  if (stage === "video")
    // every shot is at least the model's minimum clip length (Omni 3 s, Seedance 4 s)
    return { cost: (m.video?.pricing.perSecond ?? 0) * shots * Math.max(m.video?.pricing.minClipSec ?? 0, totalSec / shots), secs: 120 * Math.ceil(shots / 3), calls: shots };
  const tin = 600 + idx * 350;
  const tout = stage === "script" ? 600 : 450;
  const t = m.text!.pricing;
  return { cost: (tin * t.inPerMTok + tout * t.outPerMTok) / 1e6, secs: 12, calls: 1 };
}

export function planPipelines(
  specs: PipelineSpec[],
  ctx: PlanContext,
  vendorLabel: (v: Vendor) => string = (v) => v,
): Plan {
  const shots = ctx.assumedShots ?? 4;
  const totalSec = ctx.totalDurationSec ?? 12;
  const byKey = new Map<string, PlannedNode>();
  const pipelines: PlannedPipeline[] = [];
  let nodesTotal = 0;

  for (const [i, requested] of specs.entries()) {
    // stage benchmarks run one stage on its own; pipelines drop stages their video vendor cannot use
    const spec = ctx.golden ? requested : effectiveSpec(requested);
    validateSpec(spec, ctx.golden ? "stage" : "pipeline");
    const mode: PipelineMode = ctx.modes?.[i] ?? "creative";
    const nodeKeys: Partial<Record<StageId, string>> = {};
    for (const stage of STAGE_ORDER) {
      const vendor = spec[stage];
      if (!vendor) continue;
      const modality = CAPABILITY_MATRIX[stage].modality;
      const model = MODELS[vendor][modality]?.id;
      if (!model) throw new PlanError(`${vendor} has no ${modality} model configured`);
      const deps = ctx.golden ? [] : [...STAGES[stage].deps, ...(STAGES[stage].optionalDeps ?? [])].map((d) => nodeKeys[d]!).filter(Boolean);
      const promptVersion = ctx.promptVersions[stage] ?? 1;
      const nodeMode = effectiveMode(stage, mode, ctx.direction);
      // creative keys are unchanged; directed keys also cover the exact direction this stage receives
      const directed = nodeMode === "directed" ? [["directed", directionEntriesFor(stage, ctx.direction)]] : [];
      // keys without uploads are unchanged; with uploads they also cover the exact files and the replace/reference choice
      const uploads = ctx.assetKeys?.[stage] ? [["assets", ctx.assetKeys[stage]]] : [];
      const key = sha([stage, vendor, model, promptVersion, ctx.styleVersion, ctx.briefHash, !!ctx.golden, [...deps].sort(), ...directed, ...uploads]);
      nodeKeys[stage] = key;
      nodesTotal++;
      if (!byKey.has(key)) {
        const e = estimateNode(stage, vendor, shots, totalSec);
        const reused = !!ctx.cachedKeys?.has(key);
        byKey.set(key, { key, stage, vendor, model, promptVersion, mode: nodeMode, deps, reused, estCostUsd: reused ? 0 : e.cost, estSeconds: reused ? 0 : e.secs, estCalls: reused ? 0 : e.calls });
      }
    }
    const base = ctx.golden ? vendorLabel(Object.values(spec)[0] as Vendor) : pipelineLabel(spec, vendorLabel);
    pipelines.push({ spec, mode, label: mode === "directed" ? `${base} · directed` : base, nodeKeys });
  }

  const nodes = [...byKey.values()];
  const reused = nodes.filter((n) => n.reused).length;
  return {
    nodes,
    pipelines,
    totals: {
      pipelines: pipelines.length,
      nodesTotal,
      nodesUnique: nodes.length,
      nodesReused: reused,
      nodesDeduped: nodesTotal - nodes.length,
      uniqueCalls: nodes.reduce((a, n) => a + n.estCalls, 0),
      estCostUsd: nodes.reduce((a, n) => a + n.estCostUsd, 0),
      estSeconds: nodes.reduce((a, n) => a + n.estSeconds, 0),
    },
  };
}

/** Cartesian product of eligible vendors per stage. mediaOnlyVendors etc. can be narrowed via `allowed`. */
export function generateMatrix(
  stages: StageId[],
  allowed: Partial<Record<StageId, Vendor[]>> = {},
  maxPipelines = 24,
): { specs: PipelineSpec[]; total: number; truncated: boolean } {
  const options = stages.map((s) => {
    const base = eligibleVendors(s);
    const sel = allowed[s]?.filter((v) => base.includes(v));
    return (sel && sel.length ? sel : base) as Vendor[];
  });
  const total = options.reduce((a, o) => a * o.length, 1);
  const specs: PipelineSpec[] = [];
  const walk = (i: number, cur: PipelineSpec) => {
    if (specs.length >= maxPipelines) return;
    if (i === stages.length) return void specs.push({ ...cur });
    for (const v of options[i]) walk(i + 1, { ...cur, [stages[i]]: v });
  };
  walk(0, {});
  return { specs, total, truncated: total > specs.length };
}

export interface StaleNodeInput {
  id: string;
  stage: string;
  promptVersion: number;
  styleVersion: number;
  deps: string[]; // node ids
}

/**
 * A node is stale when its pinned prompt/style version is no longer current, or when any
 * upstream node is stale (stale-ness propagates downstream).
 */
export function computeStale(
  nodes: StaleNodeInput[],
  current: { prompts: Record<string, number>; style: number },
): Set<string> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const memo = new Map<string, boolean>();
  const visit = (id: string): boolean => {
    if (memo.has(id)) return memo.get(id)!;
    const n = byId.get(id);
    if (!n) return false;
    memo.set(id, false);
    const own = n.promptVersion !== (current.prompts[n.stage] ?? n.promptVersion) || n.styleVersion !== current.style;
    const res = own || n.deps.some(visit);
    memo.set(id, res);
    return res;
  };
  return new Set(nodes.filter((n) => visit(n.id)).map((n) => n.id));
}
