import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { mediaPath } from "@/lib/media";
import { artifacts, directorNotes, directorRuns, directorSteps } from "@/lib/db/schema";
import { MODELS, VENDOR_LABEL, type Vendor } from "@/config/models";
import { getAdapter, isVendorMock } from "@/lib/providers";
import { getSettings } from "@/lib/settings";
import { monthlyRealSpend } from "@/lib/pipeline/repo";
import { getBrief } from "@/lib/pipeline/service";
import { PlanError } from "@/lib/pipeline/planner";
import type { Brief } from "@/lib/pipeline/types";
import { PANELS_PER_SHEET, modelIds, restitchDirector, type RerollMode, rerollShot, rerollUnit, reviewScene, beatOptions, startDirector, isDirectorActive, stepOutput, type Choice, type ClipOutput, type StitchOutput } from "./runner";
import { MAX_SHOTS, applyScriptEdits, castFromSteps, firstShotId, shotRange, unitsOf, type Scene } from "./script";
import { markedFrame, packshotPhoto } from "./stitch";
import { REFERENCES_SLOT, takePrompt } from "./assemble";
import { panelLine } from "./prompts";
import type { Breakdown, DirectorScript, ScriptShot } from "./schemas";
import type { DirectorConfig, DirectorEstimate, DirectorStyle, DirectorVendors, FixChoice, NoteBox, NoteDetail, NoteRef, ShotEdit } from "./types";
import { applyChoices } from "./scenefix";

export interface DirectorRequest {
  briefId: string;
  vendors: DirectorVendors;
  style?: DirectorStyle;
  /** ignored: runs have no spend cap any more (the field is accepted so older callers keep working) */
  runCapUsd?: number;
  name?: string;
  /** "scene" (default) or "shot" */
  unit?: "shot" | "scene";
  /** re-make a failed video take automatically, once (default false: the human review decides) */
  retryVideo?: boolean;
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
    shotSec: shotRange(vp.minClipSec, vp.maxClipSec),
    maxRegenerations: 1,
    unit: req.unit === "shot" ? "shot" : "scene",
    // a whole same-place scene is one take, as long as the video model allows (Omni 15 s, Seedance 30 s)
    sceneMaxSec: vp.maxClipSec ?? 15,
    retryVideo: req.retryVideo === true,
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
  // every person on screen gets a reference (no cast cap since 2026-12-08): assume three; and a close view per spot (about three)
  const chars = 3;
  const spots = 3;
  const genRefs = (a.characters?.images.length ? 0 : chars) + (a.product?.images.length ? 0 : 1) + (a.locations?.images.length ? 0 : 1) + spots;
  // the storyboard: every camera set-up (about one per 3 s of ad) is a panel on one sheet of up to 9
  const setups = Math.min(MAX_SHOTS, Math.max(shots, Math.round(total / 3)));
  const sheets = Math.ceil(setups / PANELS_PER_SHEET);
  const images = Math.ceil((genRefs + sheets) * 1.25);
  // image checks, video checks and editor cuts
  const checks = Math.ceil((genRefs + sheets) * 1.3) + shots * 2;
  const text = getAdapter(cfg.vendors.script);
  const img = getAdapter(cfg.vendors.image);
  const vid = getAdapter(cfg.vendors.video);
  const lines = [
    // the two planning calls (plan, then shots) think at high effort. Coke run 74671375 spent about $1.40 on them plus
    // the breakdown and take-prompt calls, which are gone (2026-12-08: code writes the take prompts)
    { label: "Script (plan + shots)", count: 2, usd: text.estimateCost("text", { tokensIn: 25000, tokensOut: 40000 }) },
    { label: "Character sheets (text)", count: chars, usd: chars * text.estimateCost("text", { tokensIn: 2500, tokensOut: 600 }) },
    { label: "Checks and picks", count: checks, usd: checks * text.estimateCost("text", { tokensIn: 3500, tokensOut: 900 }) },
    { label: "Reference images + storyboard sheet (incl. ~25% regenerations)", count: images, usd: images * img.estimateCost("image", { images: 1, inputImages: 2 }) },
    cfg.retryVideo
      ? { label: `Video: ~${shots} ${sceneMode ? "scene takes" : "clips"}, ~${seconds} s generated (+ ~25% re-takes after video checks)`, count: shots, usd: vid.estimateCost("video", { seconds: Math.ceil(seconds * 1.25) }) }
      : { label: `Video: ~${shots} ${sceneMode ? "scene takes" : "clips"}, ~${seconds} s generated (no automatic re-takes: re-rolls come from your review)`, count: shots, usd: vid.estimateCost("video", { seconds }) },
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
      // the closing product shot is decided here, once: it takes its 2 s out of the shots' length budget
      briefSnapshot: JSON.stringify({ ...brief, packshot: packshotPhoto(brief) }),
      config: JSON.stringify(cfg),
      estimate: JSON.stringify(estimate),
      createdAt: Date.now(),
    })
    .run();
  startDirector(id);
  return { runId: id };
}

/** Steps copied by a video re-run: the script, references, storyboard and their checks. */
const REUSED_STEP = /^(script|sheet:|ref:|keyframe:)/;

/**
 * Video-model comparison: a new run that reuses another run's script, references and keyframes
 * (copied at $0, same images), and only makes new clips with `video` (the take prompts are written by code).
 * Both ads then differ only in the video model.
 */
export function rerunWithVideo(sourceRunId: string, video: Vendor, unit?: "shot" | "scene"): { runId: string } {
  const db = getDb();
  const src = db.select().from(directorRuns).where(eq(directorRuns.id, sourceRunId)).get();
  if (!src) throw new PlanError("Run not found");
  if (isDirectorActive(sourceRunId)) throw new PlanError("Wait until the run has finished");
  const srcCfg = JSON.parse(src.config) as DirectorConfig;
  const brief = JSON.parse(src.briefSnapshot) as Brief;
  if (!stepOutput(sourceRunId, "script")) throw new PlanError("That run has no script to reuse");
  const cfg = directorConfig({ briefId: src.briefId, vendors: { ...srcCfg.vendors, video }, style: srcCfg.style });
  // keep the source's shot lengths valid: the new video model must allow them
  cfg.shotSec = srcCfg.shotSec;
  cfg.unit = unit ?? cfg.unit;
  const reused = REUSED_STEP;
  const vp = MODELS[video].video!.pricing;
  if ((vp.minClipSec ?? 0) > cfg.shotSec.min || (vp.maxClipSec ?? 99) < cfg.shotSec.max) throw new PlanError(`${VENDOR_LABEL[video]} cannot make ${cfg.shotSec.min}–${cfg.shotSec.max} s clips`);

  const script = stepOutput<DirectorScript>(sourceRunId, "script")!.output;
  const seconds = script.shots.reduce((a, s) => a + s.durationSec, 0);
  const lines = [
    { label: "Reused from the source run: script, references, keyframes and checks", count: 1, usd: 0 },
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

/**
 * A unit's plan as runs since 2026-12-08 make it, all by code: the take prompt (its image list is filled in when
 * the clip is made, from the images really sent) and the storyboard panel caption of its first shot.
 */
function codePlan(s: DirectorScript, u: ScriptShot, style: DirectorStyle, brief: Brief) {
  const shots = (u as Scene).shotIds?.length ? (u as Scene).shotIds.map((id) => s.shots.find((x) => x.id === id)!).filter(Boolean) : [u];
  const prompt = takePrompt({ script: s, shots, durationSec: u.durationSec, aspectRatio: brief.aspectRatio, style, cameraNote: brief.direction?.camera })
    .replace(REFERENCES_SLOT, "REFERENCES\n(the images sent with each attempt, listed in the exact prompts below)")
    .replace(/\[\[ref:[^\]]+\]\]/g, "");
  const first = s.shots.findIndex((x) => x.id === shots[0].id);
  return { videoPrompt: prompt, keyframePrompt: panelLine(s, shots[0], first + 1), continuityIn: "", continuityOut: "" };
}

export function directorSnapshot(runId: string) {
  const db = getDb();
  const run = db.select().from(directorRuns).where(eq(directorRuns.id, runId)).get();
  if (!run) return null;
  const steps = db.select().from(directorSteps).where(eq(directorSteps.runId, runId)).orderBy(asc(directorSteps.createdAt)).all();
  const arts = steps.length ? db.select().from(artifacts).where(inArray(artifacts.nodeId, steps.map((s) => s.id))).all() : [];
  const notes = db.select().from(directorNotes).where(eq(directorNotes.runId, runId)).orderBy(asc(directorNotes.createdAt)).all();
  // the script as the run uses it: the director's, with the reviewer's rewrites laid over it
  const rawScript = stepOutput<DirectorScript>(runId, "script")?.output ?? null;
  const script = rawScript ? applyScriptEdits(rawScript, (JSON.parse(run.config) as DirectorConfig).scriptEdits) : null;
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
  const briefSnap = JSON.parse(run.briefSnapshot) as Brief;
  const units = script ? unitsOf(script, cfgUnits) : [];
  const shots = script
    ? units.map((shot, i) => {
        const videos = stepView.filter((s) => s.step === "video" && s.item === shot.id);
        const choices = stepView.filter((x) => x.step === "clipchoice" && x.item === shot.id && x.status === "success");
        const current = choices.at(-1) ?? [...videos].filter((v) => v.status === "success").sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0))[0];
        const rerolls = notes.filter((n) => n.shotId === shot.id).map((n) => ({ noteId: n.id, keyframe: checked(`reroll:${n.id}:keyframe:${firstShotId(shot)}`) }));
        const videoChecks = stepView.filter((x) => x.step === "videocheck" && x.item === shot.id).map((x) => ({ key: x.key, status: x.status, items: x.output?.items ?? [], fix: x.output?.fix ?? "", error: x.error }));
        const oldPlan = breakdown || stepView.some((x) => x.key.startsWith("sceneprompt:"));
        // what a re-roll of this scene costs, from what its last take really cost (a new panel adds its image and check)
        const lastOf = (f: (x: (typeof stepView)[number]) => boolean) => [...stepView].reverse().find((x) => x.status === "success" && f(x))?.costUsd ?? 0;
        const opener = firstShotId(shot);
        const panelRe = new RegExp(`(^|:)keyframe:${opener}:(image|check):`);
        const panelUsd = lastOf((x) => panelRe.test(x.key) && x.key.includes(":image:")) + lastOf((x) => panelRe.test(x.key) && x.key.includes(":check:"));
        const rerollEstimate = {
          video: lastOf((x) => x.step === "video" && x.item === shot.id) + lastOf((x) => x.step === "videocheck" && x.item === shot.id) + lastOf((x) => x.step === "edit" && x.item === shot.id),
          panel: panelUsd || 0.17,
        };
        return {
          shot,
          scene: (shot as Scene).shotIds ? { shotIds: (shot as Scene).shotIds } : null,
          plan: !oldPlan
            ? codePlan(script, shot, cfgUnits.style, briefSnap)
            : (shot as Scene).shotIds
            ? { videoPrompt: ((o) => o?.beats ?? o?.videoPrompt ?? "")(stepView.find((x) => x.key === `sceneprompt:${shot.id}` && x.status === "success")?.output), keyframePrompt: breakdown?.shots.find((x) => x.shotId === firstShotId(shot))?.keyframePrompt ?? "", continuityIn: "", continuityOut: "" }
            : (breakdown?.shots.find((x) => x.shotId === shot.id) ?? breakdown?.shots[i] ?? null),
          keyframe: checked(`keyframe:${firstShotId(shot)}`),
          rerolls,
          videos: videos.map((v) => ({ key: v.key, attempt: v.attempt, status: v.status, error: v.error, output: v.output as ClipOutput | null, prompt: v.prompt, costUsd: v.costUsd, reroll: v.key.startsWith("reroll:") })),
          currentClip: (current?.output as ClipOutput | undefined) ?? null,
          videoChecks,
          rerollEstimate,
          edit: current?.output ? ([...stepView].reverse().find((x) => x.key.startsWith(`edit:${shot.id}:${(current.output as ClipOutput).path}`) && x.status === "success")?.output ?? null) : null,
        };
      })
    : [];

  // the storyboard sheets (runs made before the storyboard have none: their keyframes show per shot)
  const sheetNos = [...new Set(stepView.map((s) => /^keyframe:board:(\d+):/.exec(s.key)?.[1]).filter((x): x is string => !!x))].sort();
  const storyboard = sheetNos.map((n) => ({ sheet: Number(n), ...checked(`keyframe:board:${n}`) }));

  const stitches = stepView.filter((s) => s.step === "stitch").map((s) => ({ version: s.attempt, status: s.status, error: s.error, output: s.output as StitchOutput | null, finishedAt: s.finishedAt }));

  const costByStep: Record<string, number> = {};
  for (const s of stepView) costByStep[s.step] = (costByStep[s.step] ?? 0) + s.costUsd;

  const cfg = JSON.parse(run.config) as DirectorConfig;
  return {
    run: { ...run, config: cfg, estimate: parse<DirectorEstimate>(run.estimate), active: isDirectorActive(runId), briefSnapshot: undefined },
    brief: parse<Brief>(run.briefSnapshot),
    script,
    /** the director's own version of every shot the reviewer rewrote (to compare, or to go back to) */
    scriptOriginal: Object.fromEntries(
      Object.keys(cfg.scriptEdits ?? {})
        .map((id) => rawScript?.shots.find((x) => x.id === id))
        .filter((x): x is ScriptShot => !!x)
        .map((x) => [x.id, { actionSteps: x.actionSteps, characterIds: x.characterIds, action: x.action }]),
    ),
    references,
    storyboard,
    shots,
    stitches,
    notes: notes.map((n) => ({ ...n, detail: parse<NoteDetail>(n.detail) ?? {} })),
    steps: stepView.map(({ prompt: _p, output: _o, media: _m, ...rest }) => rest),
    costByStep,
    vendors: Object.fromEntries((["script", "image", "video"] as const).map((k) => [k, { vendor: cfg.vendors[k] as Vendor, label: VENDOR_LABEL[cfg.vendors[k]], mock: isVendorMock(cfg.vendors[k]) }])),
  };
}

// ------------------------------------------------------------------ step 9: human review

export interface NoteInput {
  shotId: string;
  /** time in the stitched ad, when known */
  timeSec?: number | null;
  text: string;
  clipTimeSec?: number;
  clipPath?: string;
  box?: NoteBox;
  ref?: NoteRef;
}

/**
 * A reviewer's note on one scene. With a moment in the scene's clip (and a box drawn on it) the server saves that
 * frame with the box in red: the redo's video check compares against it. A reference image (e.g. the correct
 * product photo) goes to this scene's redo, or with scope "all" to every scene's redo from now on.
 */
export function addNote(runId: string, input: NoteInput) {
  const run = getDb().select({ id: directorRuns.id }).from(directorRuns).where(eq(directorRuns.id, runId)).get();
  if (!run) throw new PlanError("Run not found");
  const text = input.text?.trim();
  if (!text) throw new PlanError("Write what should change");
  const exists = (name?: string) => !!name && fs.existsSync(mediaPath(name));
  if (input.clipPath && !exists(input.clipPath)) throw new PlanError("That clip is not in data/media");
  if (input.ref && !exists(input.ref.path)) throw new PlanError("The reference image was not found; upload it again");
  const detail: NoteDetail = {};
  if (input.clipPath && input.clipTimeSec != null) {
    detail.clipPath = input.clipPath;
    detail.clipTimeSec = Math.round(input.clipTimeSec * 10) / 10;
    if (input.box && input.box.w > 0.01 && input.box.h > 0.01) detail.box = input.box;
    detail.framePath = markedFrame(input.clipPath, input.clipTimeSec, detail.box) ?? undefined;
  }
  if (input.ref) detail.ref = { ...input.ref, label: input.ref.label?.trim() || "the product" };
  const id = randomUUID();
  getDb()
    .insert(directorNotes)
    .values({ id, runId, shotId: input.shotId, timeSec: Number.isFinite(input.timeSec as number) ? Number(input.timeSec) : null, text: text.slice(0, 2000), status: "open", detail: JSON.stringify(detail), createdAt: Date.now() })
    .run();
  return { id };
}

export interface NoteEdit {
  text: string;
  /** a new moment in the note's clip; the marked frame is drawn again */
  clipTimeSec?: number;
  /** the same moment in the stitched ad */
  timeSec?: number | null;
  /** a new box; null removes it; absent keeps it */
  box?: NoteBox | null;
}

/**
 * Edits a note before it is used: its text and, optionally, its moment and box (the marked frame the check compares
 * against is drawn again). Only an open note (or one whose re-roll failed) can change: a note that made a take stays as
 * it was, so the history shows what that take was asked for. The clip it points at and its reference image are kept.
 */
export function updateNote(runId: string, noteId: string, edit: NoteEdit | string) {
  const e: NoteEdit = typeof edit === "string" ? { text: edit } : edit;
  const t = e.text.trim();
  if (!t) throw new PlanError("Write what should change");
  const note = getDb().select().from(directorNotes).where(and(eq(directorNotes.id, noteId), eq(directorNotes.runId, runId))).get();
  if (!note) throw new PlanError("Note not found");
  if (note.status !== "open" && note.status !== "failed") throw new PlanError("This note already made a take; add a new note instead");
  const detail = (JSON.parse(note.detail || "{}") ?? {}) as NoteDetail;
  const moved = e.clipTimeSec != null && e.clipTimeSec !== detail.clipTimeSec;
  const reboxed = e.box !== undefined && JSON.stringify(e.box ?? null) !== JSON.stringify(detail.box ?? null);
  let timeSec = note.timeSec;
  if (detail.clipPath && (moved || reboxed)) {
    if (e.clipTimeSec != null) detail.clipTimeSec = Math.round(e.clipTimeSec * 10) / 10;
    if (e.box !== undefined) {
      if (e.box && e.box.w > 0.01 && e.box.h > 0.01) detail.box = e.box;
      else delete detail.box;
    }
    if (e.timeSec !== undefined) timeSec = Number.isFinite(e.timeSec as number) ? Number(e.timeSec) : null;
    detail.framePath = markedFrame(detail.clipPath, detail.clipTimeSec ?? 0, detail.box) ?? undefined;
  }
  getDb().update(directorNotes).set({ text: t.slice(0, 2000), timeSec, detail: JSON.stringify(detail) }).where(eq(directorNotes.id, noteId)).run();
  return { id: noteId };
}

export function deleteNote(runId: string, noteId: string) {
  getDb().delete(directorNotes).where(and(eq(directorNotes.id, noteId), eq(directorNotes.runId, runId), eq(directorNotes.status, "open"))).run();
}

export function rerollFromNote(runId: string, noteId: string, mode: RerollMode) {
  if (isDirectorActive(runId)) throw new PlanError("Wait until the run has finished before re-rolling a shot");
  rerollShot(runId, noteId, mode);
}

// ------------------------------------------------------------------ step 9: the reviewer rewrites a scene's script

export interface ShotEditInput {
  id: string;
  actionSteps: { sec: number; what: string }[];
  characterIds: string[];
}

/** The run's script and config, and the scene (or shot) with that id; refuses while the run is busy. */
function sceneOf(runId: string, unitId: string) {
  const run = getDb().select().from(directorRuns).where(eq(directorRuns.id, runId)).get();
  if (!run) throw new PlanError("Run not found");
  if (isDirectorActive(runId)) throw new PlanError("Wait until the run has finished before changing its script");
  const raw = stepOutput<DirectorScript>(runId, "script")?.output;
  if (!raw) throw new PlanError("This run has no script yet");
  const cfg = JSON.parse(run.config) as DirectorConfig;
  const unit = unitsOf(applyScriptEdits(raw, cfg.scriptEdits), cfg).find((x) => x.id === unitId);
  if (!unit) throw new PlanError(`${unitId} is not a scene of this run`);
  const shotIds = (unit as Scene).shotIds ?? [unit.id];
  return { cfg, raw, shotIds };
}

/**
 * Saves the reviewer's rewrite of a scene's shots: their steps and who is in them. Timing stays as the director
 * set it. Anyone named in a step is added to the shot's people, so their reference image goes with the take.
 */
export function editSceneScript(runId: string, unitId: string, shots: ShotEditInput[]) {
  const { cfg, raw, shotIds } = sceneOf(runId, unitId);
  const edits: Record<string, ShotEdit> = { ...(cfg.scriptEdits ?? {}) };
  for (const e of shots) {
    if (!shotIds.includes(e.id)) throw new PlanError(`${e.id} is not a shot of ${unitId}`);
    const steps = e.actionSteps
      .map((x) => ({ sec: Math.min(10, Math.max(0.5, Math.round(Number(x.sec) * 10) / 10 || 1)), what: x.what.trim().replace(/\s+/g, " ").slice(0, 400) }))
      .filter((x) => x.what);
    if (!steps.length) throw new PlanError(`${e.id} needs at least one step`);
    edits[e.id] = { actionSteps: steps, characterIds: castFromSteps(raw.characters, steps, e.characterIds), editedAt: Date.now(), by: "reviewer" };
  }
  getDb().update(directorRuns).set({ config: JSON.stringify({ ...cfg, scriptEdits: edits }) }).where(eq(directorRuns.id, runId)).run();
  return { ok: true };
}

/** Puts a scene's shots back as the director wrote them. */
export function revertSceneScript(runId: string, unitId: string) {
  const { cfg, shotIds } = sceneOf(runId, unitId);
  const edits = { ...(cfg.scriptEdits ?? {}) };
  for (const id of shotIds) delete edits[id];
  getDb().update(directorRuns).set({ config: JSON.stringify({ ...cfg, scriptEdits: edits }) }).where(eq(directorRuns.id, runId)).run();
  // notes the rewrite covered go back into the take
  getDb().update(directorNotes).set({ status: "open" }).where(and(eq(directorNotes.runId, runId), eq(directorNotes.shotId, unitId), eq(directorNotes.status, "scripted"))).run();
  return { ok: true };
}

/** Re-makes one scene from its script as it is now, with all of its open notes (if any), and re-stitches. */
export function rerollScene(runId: string, unitId: string, mode: RerollMode) {
  sceneOf(runId, unitId);
  rerollUnit(runId, unitId, mode);
}

/** "Fix scene": one short Claude call compares the scene's notes and failed checks with its script (nothing saved yet). */
export function fixScene(runId: string, unitId: string, ask = "") {
  sceneOf(runId, unitId);
  reviewScene(runId, unitId, ask);
}

/** "Fix scene", one issue: judge the reviewer's own version of a step, or make new options (one short call). */
export function fixOptions(runId: string, unitId: string, issueId: string, mine = "") {
  const { cfg } = sceneOf(runId, unitId);
  const fix = cfg.sceneFixes?.[unitId];
  if (!fix?.issues.some((i) => i.id === issueId)) throw new PlanError("This choice is gone; run Fix scene again");
  beatOptions(runId, unitId, issueId, mine);
}

/** Drops a scene's "Fix scene" proposal without changing the script. */
export function discardSceneFix(runId: string, unitId: string) {
  const { cfg } = sceneOf(runId, unitId);
  const fixes = { ...(cfg.sceneFixes ?? {}) };
  delete fixes[unitId];
  getDb().update(directorRuns).set({ config: JSON.stringify({ ...cfg, sceneFixes: fixes }) }).where(eq(directorRuns.id, runId)).run();
  return { ok: true };
}

/**
 * "Fix scene", the reviewer's choices: each chosen option replaces its step in the scene's script (timing stays).
 * A note the new script now covers is marked "scripted", so it no longer goes into the take's prompt or its check
 * (the script beat does). With reroll, the scene is then made again (paid: a new take). Free otherwise.
 */
export function applySceneFix(runId: string, unitId: string, choices: FixChoice[], reroll: RerollMode | null) {
  const { cfg, raw, shotIds } = sceneOf(runId, unitId);
  const fix = cfg.sceneFixes?.[unitId];
  if (!fix) throw new PlanError("There is no Fix scene proposal for this scene; run Fix scene first");
  if (fix.pending) throw new PlanError("New options are still being made");
  const script = applyScriptEdits(raw, cfg.scriptEdits);
  const shots = shotIds.map((id) => script.shots.find((x) => x.id === id)).filter((x): x is ScriptShot => !!x);
  let result: ReturnType<typeof applyChoices>;
  try {
    result = applyChoices(shots.map((sh) => ({ id: sh.id, steps: sh.actionSteps })), fix, choices);
  } catch (e) {
    throw new PlanError((e as Error).message);
  }
  const edits: Record<string, ShotEdit> = { ...(cfg.scriptEdits ?? {}) };
  const byDirector = choices.some((c) => typeof c.pick === "number");
  const noteIds = [...new Set(result.used.map((i) => i.noteId).filter((x): x is string => !!x))];
  for (const [id, steps] of Object.entries(result.steps)) {
    const sh = shots.find((x) => x.id === id)!;
    edits[id] = {
      actionSteps: steps,
      characterIds: castFromSteps(raw.characters, steps, sh.characterIds),
      editedAt: Date.now(),
      by: byDirector ? "director" : "reviewer",
      summary: byDirector ? fix.summary : undefined,
      notesUsed: noteIds,
    };
  }
  const fixes = { ...(cfg.sceneFixes ?? {}) };
  delete fixes[unitId];
  const db = getDb();
  db.update(directorRuns).set({ config: JSON.stringify({ ...cfg, scriptEdits: edits, sceneFixes: fixes }) }).where(eq(directorRuns.id, runId)).run();
  if (noteIds.length) db.update(directorNotes).set({ status: "scripted" }).where(and(eq(directorNotes.runId, runId), inArray(directorNotes.id, noteIds))).run();
  if (reroll) rerollUnit(runId, unitId, reroll);
  return { ok: true, changed: Object.keys(result.steps).length, scripted: noteIds.length };
}

export function restitch(runId: string) {
  if (isDirectorActive(runId)) throw new PlanError("Wait until the run has finished");
  const run = getDb().select({ status: directorRuns.status }).from(directorRuns).where(eq(directorRuns.id, runId)).get();
  if (!run) throw new PlanError("Run not found");
  if (run.status !== "completed") throw new PlanError("Only a finished run can be re-stitched; use Resume first");
  restitchDirector(runId);
}
