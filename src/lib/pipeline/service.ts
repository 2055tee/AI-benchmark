import { randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { briefs, pipelines, runs, stageNodes } from "@/lib/db/schema";
import { STAGE_ORDER, type StageId } from "@/config/capabilities";
import { VENDOR_LABEL, type Vendor } from "@/config/models";
import { getSettings } from "@/lib/settings";
import { isVendorMock } from "@/lib/providers";
import { sha } from "./compiler";
import { PlanError, planPipelines, type Plan } from "./planner";
import { getCurrentVersions, getStyle, ensurePromptDefaults } from "./prompts";
import { cachedKeysFor, monthlyRealSpend } from "./repo";
import { startRun } from "./runner";
import { SEED_BRIEFS } from "./stages";
import { hasDirection, normalizeDirection } from "./direction";
import { ASSET_SLOTS, normalizeAssets, normalizeEndCard } from "./assets";
import type { Brief, PipelineMode, PipelineSpec, StyleSettings } from "./types";

// ------------------------------------------------------------------ briefs

type BriefRow = typeof briefs.$inferSelect;

function rowToBrief(r: BriefRow): Brief {
  let direction: unknown = {};
  let assets: unknown = {};
  let endCard: unknown = {};
  try {
    direction = JSON.parse(r.direction || "{}");
    assets = JSON.parse(r.assets || "{}");
    endCard = JSON.parse(r.endCard || "{}");
  } catch {
    /* keep empty */
  }
  return {
    id: r.id,
    name: r.name,
    product: r.product,
    audience: r.audience,
    tone: r.tone,
    durationSec: r.durationSec,
    aspectRatio: r.aspectRatio,
    brandNotes: r.brandNotes,
    direction: normalizeDirection(direction),
    assets: normalizeAssets(assets),
    endCard: normalizeEndCard(endCard),
  };
}

function briefColumns(input: BriefInput) {
  const { direction, assets, endCard, ...rest } = input;
  return { ...rest, direction: JSON.stringify(normalizeDirection(direction)), assets: JSON.stringify(normalizeAssets(assets)), endCard: JSON.stringify(normalizeEndCard(endCard)) };
}

export function listBriefs(): Brief[] {
  seedBriefsIfEmpty();
  return getDb().select().from(briefs).orderBy(briefs.createdAt).all().map(rowToBrief);
}

export function getBrief(id: string): Brief | undefined {
  const r = getDb().select().from(briefs).where(eq(briefs.id, id)).get();
  return r ? rowToBrief(r) : undefined;
}

export function seedBriefsIfEmpty() {
  const db = getDb();
  if (db.select({ id: briefs.id }).from(briefs).limit(1).get()) return;
  let t = Date.now();
  for (const b of SEED_BRIEFS) db.insert(briefs).values({ id: randomUUID(), ...b, createdAt: t++ }).run();
}

export type BriefInput = Omit<Brief, "id">;

export function createBrief(input: BriefInput): Brief {
  const id = randomUUID();
  getDb().insert(briefs).values({ id, ...briefColumns(input), createdAt: Date.now() }).run();
  return getBrief(id)!;
}
export function updateBrief(id: string, input: BriefInput): Brief | undefined {
  getDb().update(briefs).set(briefColumns(input)).where(eq(briefs.id, id)).run();
  return getBrief(id);
}
export function deleteBrief(id: string) {
  getDb().delete(briefs).where(eq(briefs.id, id)).run();
}

// ------------------------------------------------------------------ plan / create

export interface RunRequest {
  kind: "stage" | "pipeline";
  name?: string;
  briefId: string;
  /** pipeline mode */
  specs?: PipelineSpec[];
  /** stage mode */
  stage?: StageId;
  vendors?: Vendor[];
  runCapUsd?: number;
  maxPipelines?: number;
  isDemo?: boolean;
  autoStart?: boolean;
  /** pipeline mode only. "both" runs every spec once creative and once directed. Default creative. */
  mode?: PipelineMode | "both";
  /** explicit mode per spec (used by re-runs); wins over `mode` */
  modes?: PipelineMode[];
}

export const DEFAULT_MAX_PIPELINES = 24;
export const DEFAULT_RUN_CAP_USD = 5;

export function briefHash(b: Brief): string {
  return sha([b.product, b.audience, b.tone, b.durationSec, b.aspectRatio, b.brandNotes]);
}

/** Per image stage, a hash of the uploads it uses, so changing an upload never reuses old images. */
export function assetKeys(b: Brief): Partial<Record<StageId, string>> {
  const out: Partial<Record<StageId, string>> = {};
  for (const { slot, stage } of ASSET_SLOTS) {
    const g = b.assets?.[slot];
    if (g?.images.length) out[stage] = sha([g.asReference, g.images.map((i) => i.path)]);
  }
  // the end card is part of the final video, so turning it on or changing it makes a new video node
  if (b.endCard?.enabled) out.video = sha(["endCard", b.endCard.logo?.path ?? null, b.endCard.text, b.endCard.background]);
  return out;
}

function specsOf(req: RunRequest): PipelineSpec[] {
  if (req.kind === "stage") {
    if (!req.stage) throw new PlanError("Stage Benchmark needs a stage");
    const vendors = req.vendors?.length ? req.vendors : (undefined as unknown as Vendor[]);
    if (!vendors) throw new PlanError("Pick at least one vendor");
    return vendors.map((v) => ({ [req.stage!]: v }) as PipelineSpec);
  }
  if (!req.specs?.length) throw new PlanError("No pipelines to run");
  return req.specs;
}

/** Expand the request into (spec, mode) pairs. Stage Benchmark is always creative. */
function specsWithModes(req: RunRequest, brief: Brief): { specs: PipelineSpec[]; modes: PipelineMode[] } {
  const base = specsOf(req);
  if (req.kind === "stage") return { specs: base, modes: base.map(() => "creative") };
  let specs = base;
  let modes: PipelineMode[];
  if (req.modes?.length) {
    if (req.modes.length !== base.length) throw new PlanError("modes must list one mode per pipeline");
    modes = req.modes;
  } else if (req.mode === "both") {
    specs = base.flatMap((s) => [s, s]);
    modes = base.flatMap(() => ["creative", "directed"] as PipelineMode[]);
  } else {
    const m: PipelineMode = req.mode === "directed" ? "directed" : "creative";
    modes = base.map(() => m);
  }
  if (modes.includes("directed") && !hasDirection(brief.direction))
    throw new PlanError("Directed mode needs creative direction. Fill in at least one Creative direction field on this brief (Briefs page).");
  return { specs, modes };
}

export function planRun(req: RunRequest) {
  ensurePromptDefaults();
  const brief = getBrief(req.briefId);
  if (!brief) throw new PlanError("Brief not found");
  const { specs, modes } = specsWithModes(req, brief);
  const maxPipelines = req.maxPipelines ?? DEFAULT_MAX_PIPELINES;
  if (specs.length > maxPipelines) throw new PlanError(`${specs.length} pipelines exceeds the max-pipelines cap of ${maxPipelines}`);
  const versions = getCurrentVersions();
  const base = {
    promptVersions: versions.prompts,
    styleVersion: versions.style,
    briefHash: briefHash(brief),
    assetKeys: assetKeys(brief),
    modes,
    direction: brief.direction,
    golden: req.kind === "stage",
    assumedShots: Math.max(2, Math.min(5, Math.round((brief.durationSec || 12) / 3))),
    totalDurationSec: brief.durationSec || 12,
  };
  const first = planPipelines(specs, base, (v) => VENDOR_LABEL[v]);
  const cached = cachedKeysFor(first.nodes.map((n) => n.key));
  const plan: Plan = planPipelines(specs, { ...base, cachedKeys: new Set(cached.keys()) }, (v) => VENDOR_LABEL[v]);
  const settings = getSettings();
  const real = plan.nodes.some((n) => !isVendorMock(n.vendor));
  return {
    brief,
    plan,
    cached,
    meta: {
      runCapUsd: req.runCapUsd ?? DEFAULT_RUN_CAP_USD,
      maxPipelines,
      monthlyBudgetUsd: settings.monthlyBudgetUsd,
      monthlySpentUsd: monthlyRealSpend(),
      real,
      willExceedCap: plan.totals.estCostUsd > (req.runCapUsd ?? DEFAULT_RUN_CAP_USD),
    },
  };
}

export function createRun(req: RunRequest): { runId: string; plan: Plan } {
  const { brief, plan, cached, meta } = planRun(req);
  const style: StyleSettings = getStyle().style;
  const versions = getCurrentVersions();
  const db = getDb();
  const runId = randomUUID();
  const now = Date.now();
  const name =
    req.name ||
    (req.kind === "stage" ? `${req.stage} · ${brief.name}` : `${plan.pipelines.length} pipeline${plan.pipelines.length > 1 ? "s" : ""} · ${brief.name}`);

  db.insert(runs)
    .values({
      id: runId,
      kind: req.kind,
      name,
      status: "planned",
      briefId: brief.id,
      briefSnapshot: JSON.stringify(brief),
      styleSnapshot: JSON.stringify(style),
      config: JSON.stringify({ stage: req.stage, golden: req.kind === "stage", mode: req.kind === "stage" ? "creative" : (req.modes?.length ? undefined : req.mode ?? "creative"), runCapUsd: meta.runCapUsd, maxPipelines: meta.maxPipelines, promptVersions: versions.prompts, styleVersion: versions.style }),
      estimate: JSON.stringify(plan.totals),
      spendUsd: 0,
      isDemo: req.isDemo ? 1 : 0,
      createdAt: now,
    })
    .run();

  const idByKey = new Map<string, string>();
  for (const n of plan.nodes) idByKey.set(n.key, randomUUID());
  // insert in topological-ish order (plan.nodes is built stage by stage so deps come first)
  for (const n of plan.nodes) {
    const id = idByKey.get(n.key)!;
    const hit = n.reused ? cached.get(n.key) : undefined;
    db.insert(stageNodes)
      .values({
        id,
        runId,
        stage: n.stage,
        vendor: n.vendor,
        model: n.model,
        key: n.key,
        mode: n.mode,
        promptVersion: n.promptVersion,
        styleVersion: versions.style,
        deps: JSON.stringify(n.deps.map((k) => idByKey.get(k)!)),
        status: hit ? "reused" : "pending",
        reusedFromNodeId: hit?.id ?? null,
        inputHash: hit?.inputHash ?? null,
        prompts: hit?.prompts ?? null,
        output: hit?.output ?? null,
        costUsd: hit?.costUsd ?? 0,
        latencyMs: hit?.latencyMs ?? null,
        ttftMs: hit?.ttftMs ?? null,
        tokensIn: hit?.tokensIn ?? null,
        tokensOut: hit?.tokensOut ?? null,
        retries: hit?.retries ?? 0,
        schemaValid: hit?.schemaValid ?? null,
        isMock: hit?.isMock ?? 0,
        startedAt: hit ? now : null,
        finishedAt: hit ? now : null,
      })
      .run();
  }
  plan.pipelines.forEach((p, i) => {
    const nodeMap: Record<string, string> = {};
    for (const stage of STAGE_ORDER) {
      const k = p.nodeKeys[stage];
      if (k) nodeMap[stage] = idByKey.get(k)!;
    }
    db.insert(pipelines).values({ id: randomUUID(), runId, label: p.label, spec: JSON.stringify(p.spec), nodeMap: JSON.stringify(nodeMap), position: i, mode: p.mode }).run();
  });

  if (req.autoStart !== false) startRun(runId);
  return { runId, plan };
}

/** Re-run the same pipelines under the current prompt versions. Unchanged nodes are reused from cache. */
export function rerunWithCurrentPrompts(runId: string): { runId: string } {
  const db = getDb();
  const run = db.select().from(runs).where(eq(runs.id, runId)).get();
  if (!run) throw new PlanError("Run not found");
  const cfg = JSON.parse(run.config);
  const pls = db.select().from(pipelines).where(eq(pipelines.runId, runId)).orderBy(pipelines.position).all();
  const specs = pls.map((p) => JSON.parse(p.spec) as PipelineSpec);
  const uniq = run.kind === "stage" ? specs.map((s) => Object.values(s)[0] as Vendor) : undefined;
  const created = createRun(
    run.kind === "stage"
      ? { kind: "stage", briefId: run.briefId, stage: cfg.stage, vendors: uniq, runCapUsd: cfg.runCapUsd, name: `${run.name} (re-run)` }
      : { kind: "pipeline", briefId: run.briefId, specs, modes: pls.map((p) => (p.mode === "directed" ? "directed" : "creative")), runCapUsd: cfg.runCapUsd, maxPipelines: Math.max(cfg.maxPipelines ?? 24, specs.length), name: `${run.name} (re-run)` },
  );
  return { runId: created.runId };
}

export function latestRunId(): string | undefined {
  return getDb().select({ id: runs.id }).from(runs).orderBy(desc(runs.createdAt)).limit(1).get()?.id;
}
