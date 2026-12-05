import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { artifacts, directorNotes, directorRuns, directorSteps } from "@/lib/db/schema";
import { MODELS, VENDOR_LABEL, type Vendor } from "@/config/models";
import { getAdapter, isVendorMock } from "@/lib/providers";
import { getSettings } from "@/lib/settings";
import { monthlyRealSpend } from "@/lib/pipeline/repo";
import { getBrief } from "@/lib/pipeline/service";
import { PlanError } from "@/lib/pipeline/planner";
import type { Brief } from "@/lib/pipeline/types";
import { modelIds, restitchDirector, type RerollMode, rerollShot, startDirector, isDirectorActive, stepOutput, type Choice, type ClipOutput, type StitchOutput } from "./runner";
import { MAX_SHOTS, firstShotId, shotRange, unitsOf, type Scene } from "./script";
import type { Breakdown, DirectorScript } from "./schemas";
import type { DirectorConfig, DirectorEstimate, DirectorStyle, DirectorVendors } from "./types";

export const DEFAULT_DIRECTOR_CAP_USD = 5;

export interface DirectorRequest {
  briefId: string;
  vendors: DirectorVendors;
  style?: DirectorStyle;
  runCapUsd?: number;
  name?: string;
  /** "scene" (default) or "shot" */
  unit?: "shot" | "scene";
  /** add the craft text to every video prompt (default true); false makes the same prompt without it, to compare */
  useCraftText?: boolean;
}

function validateVendors(v: DirectorVendors) {
  if (!v || !MODELS[v.script]?.text) throw new PlanError("The script step needs a vendor with a text model (OpenAI, Claude or Gemini)");
  if (!MODELS[v.image]?.image) throw new PlanError("The image step needs a vendor with an image model (OpenAI, Gemini or ByteDance)");
  if (!MODELS[v.video]?.video) throw new PlanError("The video step needs a vendor with a video model (Gemini or ByteDance)");
}

export function directorConfig(req: DirectorRequest): DirectorConfig {
  validateVendors(req.vendors);
  const vp = MODELS[req.vendors.video].video!.pricing;
  return {
    vendors: req.vendors,
    models: modelIds(req.vendors),
    style: req.style === "creative" ? "creative" : "realistic",
    runCapUsd: req.runCapUsd && req.runCapUsd > 0 ? req.runCapUsd : DEFAULT_DIRECTOR_CAP_USD,
    shotSec: shotRange(vp.minClipSec, vp.maxClipSec),
    maxRegenerations: 1,
    unit: req.unit === "shot" ? "shot" : "scene",
    // a whole same-place scene is one take, as long as the video model allows (Omni 15 s, Seedance 30 s)
    sceneMaxSec: vp.maxClipSec ?? 15,
    useCraftText: req.useCraftText !== false,
  };
}

/**
 * Cost before the run, from the brief alone (the script does not exist yet). It assumes quick
 * cutting (about 2 s on screen per shot), one person and one location unless photos are uploaded, and that a quarter
 * of all images fail a check and are made twice.
 */
export function estimateDirector(brief: Brief, cfg: DirectorConfig): DirectorEstimate {
  const total = brief.durationSec || 12;
  // the director picks shot lengths; assume quick cutting (about 2 s on screen per shot), each shot a clip of the shortest length
  const sceneMode = cfg.unit === "scene";
  // scene mode: about one take per 6 s of ad, each 30% longer than its screen time plus 1 s lead-in
  const shots = sceneMode ? Math.max(1, Math.round(total / 6)) : Math.min(MAX_SHOTS, Math.max(2, Math.round(total / 2)));
  const seconds = sceneMode ? Math.ceil(total * 1.3) + shots : shots * (cfg.shotSec.min + 1);
  const a = brief.assets ?? {};
  const chars = 1;
  const genRefs = (a.characters?.images.length ? 0 : chars) + (a.product?.images.length ? 0 : 1) + (a.locations?.images.length ? 0 : 1);
  // a keyframe for every camera set-up (about one per 3 s of ad), not just one per scene
  const setups = Math.max(shots, Math.round(total / 3));
  const images = Math.ceil((genRefs + setups) * 1.25);
  // image checks, video checks and editor cuts
  const checks = Math.ceil((genRefs + setups) * 1.3) + shots * 2;
  const text = getAdapter(cfg.vendors.script);
  const img = getAdapter(cfg.vendors.image);
  const vid = getAdapter(cfg.vendors.video);
  const lines = [
    { label: "Script + shot breakdown", count: 2, usd: text.estimateCost("text", { tokensIn: 11000, tokensOut: 13000 }) },
    { label: "Character sheets (text)", count: chars, usd: chars * text.estimateCost("text", { tokensIn: 2500, tokensOut: 600 }) },
    { label: "Checks and picks", count: checks, usd: checks * text.estimateCost("text", { tokensIn: 3500, tokensOut: 900 }) },
    { label: "Reference images + keyframes (incl. ~25% regenerations)", count: images, usd: images * img.estimateCost("image", { images: 1, inputImages: 2 }) },
    { label: `Video: ~${shots} ${sceneMode ? "scene takes" : "clips"}, ~${seconds} s generated (+ ~25% re-takes after video checks)`, count: shots, usd: vid.estimateCost("video", { seconds: Math.ceil(seconds * 1.25) }) },
  ];
  const real = [cfg.vendors.script, cfg.vendors.image, cfg.vendors.video].some((v) => !isVendorMock(v));
  return { lines, totalUsd: lines.reduce((s, l) => s + l.usd, 0), real };
}

export function planDirector(req: DirectorRequest) {
  const brief = getBrief(req.briefId);
  if (!brief) throw new PlanError("Brief not found");
  const cfg = directorConfig(req);
  const estimate = estimateDirector(brief, cfg);
  const settings = getSettings();
  const spent = monthlyRealSpend();
  return {
    brief,
    cfg,
    estimate,
    mocked: { script: isVendorMock(cfg.vendors.script), image: isVendorMock(cfg.vendors.image), video: isVendorMock(cfg.vendors.video) },
    monthly: { budgetUsd: settings.monthlyBudgetUsd, spentUsd: spent, leftUsd: Math.max(0, settings.monthlyBudgetUsd - spent) },
  };
}

export function createDirectorRun(req: DirectorRequest): { runId: string } {
  const { brief, cfg, estimate } = planDirector(req);
  const id = randomUUID();
  const v = cfg.vendors;
  getDb()
    .insert(directorRuns)
    .values({
      id,
      name: req.name?.trim() || `${brief.name} · ${VENDOR_LABEL[v.script]} → ${VENDOR_LABEL[v.image]} → ${VENDOR_LABEL[v.video]}`,
      status: "running",
      phase: "script",
      briefId: brief.id,
      briefSnapshot: JSON.stringify(brief),
      config: JSON.stringify(cfg),
      estimate: JSON.stringify(estimate),
      createdAt: Date.now(),
    })
    .run();
  startDirector(id);
  return { runId: id };
}

/** Steps copied by a video re-run: everything before the shot breakdown, plus the keyframes and their checks. */
const REUSED_STEP = /^(script|sheet:|ref:|keyframe:)/;

/**
 * Video-model comparison: a new run that reuses another run's script, references and keyframes
 * (copied at $0, same images), and only writes a new shot breakdown and new clips with `video`.
 * Both ads then differ only in the video model.
 */
export function rerunWithVideo(sourceRunId: string, video: Vendor, runCapUsd?: number, unit?: "shot" | "scene"): { runId: string } {
  const db = getDb();
  const src = db.select().from(directorRuns).where(eq(directorRuns.id, sourceRunId)).get();
  if (!src) throw new PlanError("Run not found");
  if (isDirectorActive(sourceRunId)) throw new PlanError("Wait until the run has finished");
  const srcCfg = JSON.parse(src.config) as DirectorConfig;
  const brief = JSON.parse(src.briefSnapshot) as Brief;
  if (!stepOutput(sourceRunId, "script")) throw new PlanError("That run has no script to reuse");
  const cfg = directorConfig({ briefId: src.briefId, vendors: { ...srcCfg.vendors, video }, style: srcCfg.style, runCapUsd: runCapUsd ?? srcCfg.runCapUsd, useCraftText: srcCfg.useCraftText });
  // keep the source's shot lengths valid: the new video model must allow them
  cfg.shotSec = srcCfg.shotSec;
  cfg.unit = unit ?? cfg.unit;
  // the shot breakdown is written for a video model: reuse it only when that model is unchanged
  const reused = srcCfg.vendors.video === video ? /^(script|sheet:|ref:|keyframe:|breakdown$)/ : REUSED_STEP;
  const vp = MODELS[video].video!.pricing;
  if ((vp.minClipSec ?? 0) > cfg.shotSec.min || (vp.maxClipSec ?? 99) < cfg.shotSec.max) throw new PlanError(`${VENDOR_LABEL[video]} cannot make ${cfg.shotSec.min}–${cfg.shotSec.max} s clips`);

  const script = stepOutput<DirectorScript>(sourceRunId, "script")!.output;
  const seconds = script.shots.reduce((a, s) => a + s.durationSec, 0);
  const text = getAdapter(cfg.vendors.script);
  const lines = [
    { label: "Reused from the source run: script, references, keyframes and checks", count: 1, usd: 0 },
    { label: "Shot breakdown for the new video model", count: 1, usd: text.estimateCost("text", { tokensIn: 6000, tokensOut: 4000 }) },
    { label: `Video: ${script.shots.length} clips, ${seconds} s`, count: script.shots.length, usd: getAdapter(video).estimateCost("video", { seconds }) },
  ];
  const estimate: DirectorEstimate = { lines, totalUsd: lines.reduce((s, l) => s + l.usd, 0), real: !isVendorMock(video) || !isVendorMock(cfg.vendors.script) };

  const id = randomUUID();
  const v = cfg.vendors;
  db.insert(directorRuns)
    .values({
      id,
      name: `${brief.name} · ${VENDOR_LABEL[v.script]} → ${VENDOR_LABEL[v.image]} → ${VENDOR_LABEL[v.video]}${cfg.unit === "scene" ? " · scenes" : ""} (same keyframes as ${sourceRunId.slice(0, 8)})`,
      status: "running",
      phase: "script",
      briefId: src.briefId,
      briefSnapshot: src.briefSnapshot,
      config: JSON.stringify({ ...cfg, reusedFrom: sourceRunId }),
      estimate: JSON.stringify(estimate),
      createdAt: Date.now(),
    })
    .run();

  // copy the reused steps (cost 0 here: the source run already paid) and their images
  const steps = db.select().from(directorSteps).where(and(eq(directorSteps.runId, sourceRunId), eq(directorSteps.status, "success"))).all();
  const now = Date.now();
  for (const s of steps) {
    if (!reused.test(s.key)) continue;
    const newId = randomUUID();
    db.insert(directorSteps).values({ ...s, id: newId, runId: id, costUsd: 0, createdAt: now, finishedAt: now }).run();
    for (const a of db.select().from(artifacts).where(eq(artifacts.nodeId, s.id)).all()) db.insert(artifacts).values({ ...a, id: randomUUID(), nodeId: newId }).run();
  }
  startDirector(id);
  return { runId: id };
}

export function resumeDirector(runId: string) {
  const run = getDb().select().from(directorRuns).where(eq(directorRuns.id, runId)).get();
  if (!run) throw new PlanError("Run not found");
  if (isDirectorActive(runId)) throw new PlanError("This run is already running");
  startDirector(runId);
}

export function listDirectorRuns() {
  return getDb()
    .select({ id: directorRuns.id, name: directorRuns.name, status: directorRuns.status, phase: directorRuns.phase, spendUsd: directorRuns.spendUsd, createdAt: directorRuns.createdAt, config: directorRuns.config, finalPath: directorRuns.finalPath })
    .from(directorRuns)
    .orderBy(desc(directorRuns.createdAt))
    .limit(100)
    .all()
    .map((r) => ({ ...r, config: JSON.parse(r.config) as DirectorConfig }));
}

// ------------------------------------------------------------------ the run view the UI reads

const parse = <T>(s: string | null | undefined): T | null => {
  try {
    return s ? (JSON.parse(s) as T) : null;
  } catch {
    return null;
  }
};

export function directorSnapshot(runId: string) {
  const db = getDb();
  const run = db.select().from(directorRuns).where(eq(directorRuns.id, runId)).get();
  if (!run) return null;
  const steps = db.select().from(directorSteps).where(eq(directorSteps.runId, runId)).orderBy(asc(directorSteps.createdAt)).all();
  const arts = steps.length ? db.select().from(artifacts).where(inArray(artifacts.nodeId, steps.map((s) => s.id))).all() : [];
  const notes = db.select().from(directorNotes).where(eq(directorNotes.runId, runId)).orderBy(asc(directorNotes.createdAt)).all();
  const script = stepOutput<DirectorScript>(runId, "script")?.output ?? null;
  const breakdown = stepOutput<Breakdown>(runId, "breakdown")?.output ?? null;

  const stepView = steps.map((s) => ({
    id: s.id,
    key: s.key,
    step: s.step,
    item: s.item,
    attempt: s.attempt,
    vendor: s.vendor,
    model: s.model,
    status: s.status,
    prompt: s.prompt,
    output: parse<any>(s.output),
    error: s.error,
    costUsd: s.costUsd,
    latencyMs: s.latencyMs,
    isMock: !!s.isMock,
    createdAt: s.createdAt,
    finishedAt: s.finishedAt,
    media: arts.filter((a) => a.nodeId === s.id).map((a) => ({ path: a.path, mime: a.mime, kind: a.kind, meta: parse<any>(a.meta) })),
  }));

  /** Image attempts, checks and the final choice for one reference or keyframe (by key prefix). */
  const checked = (prefix: string) => {
    const mine = stepView.filter((s) => s.key.startsWith(`${prefix}:`));
    if (!mine.length) return null;
    const attempts = [1, 2]
      .map((n) => {
        const img = [...mine].reverse().find((s) => s.key === `${prefix}:image:${n}`);
        const chk = [...mine].reverse().find((s) => s.key === `${prefix}:check:${n}`);
        if (!img) return null;
        return { attempt: n, status: img.status, error: img.error, image: img.output as { path: string } | null, prompt: img.prompt, costUsd: img.costUsd + (chk?.costUsd ?? 0), check: chk ? { status: chk.status, items: chk.output?.items ?? [], fix: chk.output?.fix ?? "", error: chk.error } : null };
      })
      .filter(Boolean);
    const pick = mine.find((s) => s.key === `${prefix}:pick` && s.status === "success");
    const choice = mine.find((s) => s.key === `${prefix}:choice` && s.status === "success")?.output as Choice | undefined;
    const running = mine.some((s) => s.status === "running");
    return { attempts, pick: pick?.output ?? null, choice: choice ?? null, running };
  };

  const references = script
    ? [
        ...script.characters.map((c) => ({ kind: "character", id: c.id, name: c.name, detail: `${c.appearance}. Wardrobe: ${c.wardrobe}`, ...checked(`ref:character:${c.id}`), sheet: stepView.find((s) => s.key === `sheet:${c.id}` && s.status === "success")?.output ?? null })),
        { kind: "product", id: "product", name: script.product.name, detail: script.product.description, ...checked("ref:product:product"), sheet: null },
        ...script.locations.map((l) => ({ kind: "location", id: l.id, name: l.name, detail: `${l.description}. ${l.timeOfDay}`, ...checked(`ref:location:${l.id}`), sheet: null })),
        ...script.props.filter((p) => p.hero).map((p) => ({ kind: "prop", id: p.id, name: p.name, detail: p.description, ...checked(`ref:prop:${p.id}`), sheet: null })),
      ]
    : [];

  const cfgUnits = JSON.parse(run.config) as DirectorConfig;
  const units = script ? unitsOf(script, cfgUnits) : [];
  const shots = script
    ? units.map((shot, i) => {
        const videos = stepView.filter((s) => s.step === "video" && s.item === shot.id);
        const choices = stepView.filter((x) => x.step === "clipchoice" && x.item === shot.id && x.status === "success");
        const current = choices.at(-1) ?? [...videos].filter((v) => v.status === "success").sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0))[0];
        const rerolls = notes.filter((n) => n.shotId === shot.id).map((n) => ({ noteId: n.id, keyframe: checked(`reroll:${n.id}:keyframe:${firstShotId(shot)}`) }));
        const videoChecks = stepView.filter((x) => x.step === "videocheck" && x.item === shot.id).map((x) => ({ key: x.key, status: x.status, items: x.output?.items ?? [], fix: x.output?.fix ?? "", error: x.error }));
        return {
          shot,
          scene: (shot as Scene).shotIds ? { shotIds: (shot as Scene).shotIds } : null,
          plan: (shot as Scene).shotIds
            ? { videoPrompt: ((o) => o?.beats ?? o?.videoPrompt ?? "")(stepView.find((x) => x.key === `sceneprompt:${shot.id}` && x.status === "success")?.output), keyframePrompt: breakdown?.shots.find((x) => x.shotId === firstShotId(shot))?.keyframePrompt ?? "", continuityIn: "", continuityOut: "" }
            : (breakdown?.shots.find((x) => x.shotId === shot.id) ?? breakdown?.shots[i] ?? null),
          keyframe: checked(`keyframe:${firstShotId(shot)}`),
          rerolls,
          videos: videos.map((v) => ({ key: v.key, attempt: v.attempt, status: v.status, error: v.error, output: v.output as ClipOutput | null, prompt: v.prompt, costUsd: v.costUsd, reroll: v.key.startsWith("reroll:") })),
          currentClip: (current?.output as ClipOutput | undefined) ?? null,
          videoChecks,
          edit: current?.output ? ([...stepView].reverse().find((x) => x.key.startsWith(`edit:${shot.id}:${(current.output as ClipOutput).path}`) && x.status === "success")?.output ?? null) : null,
        };
      })
    : [];

  const stitches = stepView.filter((s) => s.step === "stitch").map((s) => ({ version: s.attempt, status: s.status, error: s.error, output: s.output as StitchOutput | null, finishedAt: s.finishedAt }));

  const costByStep: Record<string, number> = {};
  for (const s of stepView) costByStep[s.step] = (costByStep[s.step] ?? 0) + s.costUsd;

  const cfg = JSON.parse(run.config) as DirectorConfig;
  return {
    run: { ...run, config: cfg, estimate: parse<DirectorEstimate>(run.estimate), active: isDirectorActive(runId), briefSnapshot: undefined },
    brief: parse<Brief>(run.briefSnapshot),
    script,
    references,
    shots,
    stitches,
    notes,
    steps: stepView.map(({ prompt: _p, output: _o, media: _m, ...rest }) => rest),
    costByStep,
    vendors: Object.fromEntries((["script", "image", "video"] as const).map((k) => [k, { vendor: cfg.vendors[k] as Vendor, label: VENDOR_LABEL[cfg.vendors[k]], mock: isVendorMock(cfg.vendors[k]) }])),
  };
}

// ------------------------------------------------------------------ step 9: human review

export function addNote(runId: string, input: { shotId: string; timeSec?: number | null; text: string }) {
  const run = getDb().select({ id: directorRuns.id }).from(directorRuns).where(eq(directorRuns.id, runId)).get();
  if (!run) throw new PlanError("Run not found");
  const text = input.text?.trim();
  if (!text) throw new PlanError("Write what should change");
  const id = randomUUID();
  getDb()
    .insert(directorNotes)
    .values({ id, runId, shotId: input.shotId, timeSec: Number.isFinite(input.timeSec as number) ? Number(input.timeSec) : null, text: text.slice(0, 2000), status: "open", createdAt: Date.now() })
    .run();
  return { id };
}

export function deleteNote(runId: string, noteId: string) {
  getDb().delete(directorNotes).where(and(eq(directorNotes.id, noteId), eq(directorNotes.runId, runId), eq(directorNotes.status, "open"))).run();
}

export function rerollFromNote(runId: string, noteId: string, mode: RerollMode) {
  if (isDirectorActive(runId)) throw new PlanError("Wait until the run has finished before re-rolling a shot");
  rerollShot(runId, noteId, mode);
}

export function restitch(runId: string) {
  if (isDirectorActive(runId)) throw new PlanError("Wait until the run has finished");
  const run = getDb().select({ status: directorRuns.status }).from(directorRuns).where(eq(directorRuns.id, runId)).get();
  if (!run) throw new PlanError("Run not found");
  if (run.status !== "completed") throw new PlanError("Only a finished run can be re-stitched; use Resume first");
  restitchDirector(runId);
}
