import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import pLimit from "p-limit";
import { and, desc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { artifacts, directorNotes, directorRuns, directorSteps } from "@/lib/db/schema";
import { MODELS } from "@/config/models";
import { getAdapter } from "@/lib/providers";
import { CancelledError, ProviderError, RefusalError, type VideoImage } from "@/lib/providers/types";
import { MIME_BY_EXT, mediaPath, saveMedia } from "@/lib/media";
import { splitPanels } from "@/lib/grid";
import { appendEndCard } from "@/lib/endcard";
import { endCardText } from "@/lib/pipeline/assets";
import { BudgetGuard } from "@/lib/pipeline/budget";
import { bus, ensureRecorder } from "@/lib/pipeline/runner";
import type { AssetImage, Brief } from "@/lib/pipeline/types";
import type { z } from "zod";
import {
  characterSheetSchema,
  checkSchema,
  directorPlanWireSchema,
  directorScriptSchema,
  directorShotsWireSchema,
  editSchema,
  pickSchema,
  sceneReviewWireSchema,
  beatOptionsWireSchema,
  type EditDecision,
  type CheckResult,
  type DirectorPlanWire,
  type DirectorScript,
  type DirectorShotsWire,
  type ScriptShot,
} from "./schemas";
import * as P from "./prompts";
import {
  characterChecklist,
  storyboardChecklist,
  locationChecklist,
  spotChecklist,
  normalizeScript,
  productChecklist,
  propChecklist,
  shotSpec,
  editInOf,
  screenOf,
  firstShotId,
  unitsOf,
  applyScriptEdits,
  clipWords,
  videoChecklist,
  type Scene,
  adBudget,
  fitLengths,
  enforceTiming,
  timingIssues,
  storyOverrun,
  overrunMessage,
  coverageIssues,
  scriptToWire,
  productOk,
} from "./script";
import { REFERENCES_SLOT, fillReferences, takePrompt } from "./assemble";
import { appendPackshot, clipFrames, stitchWithCuts } from "./stitch";
import type { DirectorConfig, DirectorPhase, NoteDetail, NoteRef, RefKind, SceneFix } from "./types";
import { normalizeReview, withOptions } from "./scenefix";

// ------------------------------------------------------------------ process state

const G = globalThis as unknown as { __director?: { handles: Map<string, AbortController> } };
const state = (G.__director ??= { handles: new Map() });

export const directorEvent = (runId: string) => `director:${runId}`;
const emit = (runId: string) => bus.emit(directorEvent(runId));

export const isDirectorActive = (runId: string) => state.handles.has(runId);

export class BudgetAbort extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BudgetAbort";
  }
}

/** A vendor refused one of the input images (a realistic face for Seedance), not the prompt text. */
export const INPUT_IMAGE_REFUSAL = /InputImage|input image|real person|PrivacyInformation/i;

// ------------------------------------------------------------------ context

interface Ctx {
  runId: string;
  brief: Brief;
  cfg: DirectorConfig;
  signal: AbortSignal;
  guard: BudgetGuard;
}

interface Img {
  path: string;
  mime: string;
}

function loadCtx(runId: string, signal: AbortSignal): Ctx {
  const run = getDb().select().from(directorRuns).where(eq(directorRuns.id, runId)).get();
  if (!run) throw new Error("Director run not found");
  const cfg = JSON.parse(run.config) as DirectorConfig;
  // no cap: the guard only keeps count of what the run has spent
  const guard = new BudgetGuard(run.spendUsd);
  return { runId, brief: JSON.parse(run.briefSnapshot), cfg, signal, guard };
}

function setRun(runId: string, patch: Partial<typeof directorRuns.$inferInsert>) {
  getDb().update(directorRuns).set(patch).where(eq(directorRuns.id, runId)).run();
  emit(runId);
}
const setPhase = (runId: string, phase: DirectorPhase) => setRun(runId, { phase });

const readImage = (img: Img, label: string): VideoImage => ({ bytes: fs.readFileSync(mediaPath(img.path)), mime: img.mime, label });
const mimeOf = (p: string) => MIME_BY_EXT[path.extname(p).slice(1).toLowerCase()] ?? "image/png";

// ------------------------------------------------------------------ steps (resumable by key)

interface StepDef {
  key: string;
  step: string;
  item?: string | null;
  attempt?: number;
  vendor?: string | null;
  model?: string | null;
  prompt?: string | null;
  estUsd?: number;
}
interface StepRun<T> {
  output: T;
  costUsd?: number;
  mock?: boolean;
}

export function stepOutput<T>(runId: string, key: string): { id: string; output: T } | undefined {
  const row = getDb()
    .select()
    .from(directorSteps)
    .where(and(eq(directorSteps.runId, runId), eq(directorSteps.key, key), eq(directorSteps.status, "success")))
    .orderBy(desc(directorSteps.createdAt))
    .get();
  return row ? { id: row.id, output: JSON.parse(row.output ?? "null") as T } : undefined;
}

async function step<T>(ctx: Ctx, def: StepDef, fn: (stepId: string) => Promise<StepRun<T>>): Promise<{ id: string; output: T }> {
  const done = stepOutput<T>(ctx.runId, def.key);
  if (done) return done;
  if (ctx.signal.aborted) throw new CancelledError();
  const est = def.estUsd ?? 0;
  if (!ctx.guard.allow(est)) throw new BudgetAbort(ctx.guard.reason);
  const id = randomUUID();
  const db = getDb();
  db.insert(directorSteps)
    .values({ id, runId: ctx.runId, key: def.key, step: def.step, item: def.item ?? null, attempt: def.attempt ?? 1, vendor: def.vendor ?? null, model: def.model ?? null, status: "running", prompt: def.prompt ?? null, createdAt: Date.now() })
    .run();
  emit(ctx.runId);
  const t0 = Date.now();
  try {
    const r = await fn(id);
    const cost = r.costUsd ?? 0;
    ctx.guard.record(cost, est);
    db.update(directorSteps)
      .set({ status: "success", output: JSON.stringify(r.output), costUsd: cost, isMock: r.mock ? 1 : 0, latencyMs: Date.now() - t0, finishedAt: Date.now() })
      .where(eq(directorSteps.id, id))
      .run();
    const run = db.select({ s: directorRuns.spendUsd }).from(directorRuns).where(eq(directorRuns.id, ctx.runId)).get();
    setRun(ctx.runId, { spendUsd: (run?.s ?? 0) + cost });
    return { id, output: r.output };
  } catch (e) {
    ctx.guard.release(est);
    const status = e instanceof CancelledError || ctx.signal.aborted ? "cancelled" : e instanceof RefusalError ? "refused" : "failed";
    // a failed call the vendor still billed (e.g. Claude at max_tokens) counts toward the run's spend
    const billed = e instanceof ProviderError ? (e.costUsd ?? 0) : 0;
    db.update(directorSteps)
      .set({ status, error: String((e as Error)?.message ?? e).slice(0, 2000), costUsd: billed, latencyMs: Date.now() - t0, finishedAt: Date.now() })
      .where(eq(directorSteps.id, id))
      .run();
    if (billed > 0) {
      ctx.guard.record(billed, 0);
      const run = db.select({ s: directorRuns.spendUsd }).from(directorRuns).where(eq(directorRuns.id, ctx.runId)).get();
      setRun(ctx.runId, { spendUsd: (run?.s ?? 0) + billed });
    }
    emit(ctx.runId);
    throw e;
  }
}

function addArtifact(stepId: string, kind: "image" | "video" | "video_final", item: string | null, p: string, mime: string, meta: unknown) {
  const id = randomUUID();
  getDb().insert(artifacts).values({ id, nodeId: stepId, kind, shotId: item, path: p, mime, meta: JSON.stringify(meta ?? {}), createdAt: Date.now() }).run();
  return id;
}

// ------------------------------------------------------------------ model calls

function textEst(ctx: Ctx, inTok: number, outTok: number) {
  return getAdapter(ctx.cfg.vendors.script).estimateCost("text", { tokensIn: inTok, tokensOut: outTok });
}

/**
 * The calls that plan the film (script, shot breakdown, a take's timed beats) think at high effort: Opus 5.5
 * defaults to medium, and at medium the director under-timed its actions. Checks, picks and edits keep the default.
 */
const PLANNING_CALLS = new Set(["director_plan", "director_script"]);
export const PLANNING_EFFORT = "high" as const;

async function structured<T>(ctx: Ctx, stepId: string, schemaName: string, prompt: string, schema: z.ZodType<T>, images: VideoImage[], mockCtx: object) {
  const a = getAdapter(ctx.cfg.vendors.script);
  const effort = PLANNING_CALLS.has(schemaName) ? PLANNING_EFFORT : undefined;
  const r = await a.generateStructured({ system: P.DIRECTOR_SYSTEM, prompt, schemaName, images, effort, signal: ctx.signal, ctx: { runId: ctx.runId, nodeId: stepId }, meta: { director: mockCtx } }, schema);
  return { output: r.data, costUsd: r.costUsd, mock: r.mock };
}

async function makeImage(ctx: Ctx, stepId: string, item: string, prompt: string, refs: VideoImage[], label: string) {
  const a = getAdapter(ctx.cfg.vendors.image);
  const r = await a.generateImage({ prompt, aspectRatio: ctx.brief.aspectRatio, references: refs, signal: ctx.signal, ctx: { runId: ctx.runId, nodeId: stepId }, meta: { label } });
  const name = saveMedia(r.bytes, r.mime);
  addArtifact(stepId, "image", item, name, r.mime, { label, references: refs.map((x) => x.label) });
  return { output: { path: name, mime: r.mime } as Img, costUsd: r.costUsd, mock: r.mock };
}

function imageEst(ctx: Ctx, refs: number) {
  return getAdapter(ctx.cfg.vendors.image).estimateCost("image", { images: 1, inputImages: refs });
}

// ------------------------------------------------------------------ check -> regenerate once -> pick

export interface Choice {
  kind: "reference" | "keyframe";
  refKind?: RefKind;
  path: string;
  mime: string;
  /** "upload" = the client's own photo, used as a hard reference with no check; "storyboard" = a panel cut from the checked storyboard sheet */
  source: "generated" | "upload" | "storyboard";
  attempt: number;
  attempts: number;
  passed: boolean;
  flagged: boolean;
  reason: string;
  /** false when the check found the product wrong (items tagged PRODUCT:); absent when unchecked or older runs */
  productOk?: boolean;
}

interface CheckedSpec {
  /** false: on a failed check keep the image and note it, no regeneration (keyframes, which are only a guide) */
  regenerate?: boolean;
  /** key prefix: "ref:character:c1", "keyframe:s2", "reroll:<note>:keyframe:s2" */
  prefix: string;
  kind: "reference" | "keyframe";
  refKind?: RefKind;
  item: string;
  what: string;
  spec: string;
  items: string[];
  prompt: string;
  refs: VideoImage[];
  /** approved reference images the checker compares against (sent after the checked image) */
  compare?: VideoImage[];
}

async function runCheck(ctx: Ctx, s: CheckedSpec, img: Img, attempt: number): Promise<CheckResult & { pass: boolean }> {
  const compare = (s.compare ?? []).slice(0, 6);
  const prompt = P.checkPrompt(s.what, s.spec, s.items, compare.map((c) => c.label ?? "reference"));
  const r = await step(ctx, { key: `${s.prefix}:check:${attempt}`, step: "check", item: s.item, attempt, vendor: ctx.cfg.vendors.script, model: ctx.cfg.models.script, prompt, estUsd: textEst(ctx, 3500, 900) }, (id) =>
    structured(ctx, id, "director_check", prompt, checkSchema, [readImage(img, s.what), ...compare], { items: s.items, attempt }),
  );
  // a missing answer counts as "not ok"; answers are matched by position
  const items = s.items.map((item, i) => r.output.items[i] ?? { item, ok: false, note: "not answered" });
  return { items, fix: r.output.fix, pass: items.every((x) => x.ok) };
}

async function generateChecked(ctx: Ctx, s: CheckedSpec): Promise<Choice> {
  const choiceKey = `${s.prefix}:choice`;
  const done = stepOutput<Choice>(ctx.runId, choiceKey);
  if (done) return done.output;

  const gen = (attempt: number, prompt: string) =>
    step(ctx, { key: `${s.prefix}:image:${attempt}`, step: s.kind, item: s.item, attempt, vendor: ctx.cfg.vendors.image, model: ctx.cfg.models.image, prompt, estUsd: imageEst(ctx, s.refs.length) }, (id) =>
      makeImage(ctx, id, s.item, prompt, s.refs, `${s.what} (attempt ${attempt})`),
    );

  const a1 = (await gen(1, s.prompt)).output;
  let choice: Omit<Choice, "kind" | "refKind" | "source">;
  let c1: (CheckResult & { pass: boolean }) | null = null;
  try {
    c1 = await runCheck(ctx, s, a1, 1);
  } catch (e) {
    if (e instanceof CancelledError || e instanceof BudgetAbort) throw e;
    choice = { ...a1, attempt: 1, attempts: 1, passed: false, flagged: true, reason: `not checked: ${(e as Error).message}` };
  }
  const p1 = c1 ? productOk(c1.items) : undefined;
  if (c1?.pass) choice = { ...a1, attempt: 1, attempts: 1, passed: true, flagged: false, reason: "passed every check", productOk: true };
  else if (c1 && s.regenerate === false)
    choice = { ...a1, attempt: 1, attempts: 1, passed: false, flagged: true, productOk: p1, reason: `failed the check (${c1.items.filter((x) => !x.ok).length} item(s)); kept as a guide, not regenerated${p1 ? "" : "; its product is wrong, so the video model does not get it"}` };
  else if (c1 && ctx.cfg.maxRegenerations < 1) choice = { ...a1, attempt: 1, attempts: 1, passed: false, flagged: true, reason: "failed the check; regeneration is off", productOk: p1 };
  else if (c1) {
    let a2: Img | null = null;
    try {
      a2 = (await gen(2, s.prompt + P.fixLine(c1.fix || c1.items.filter((x) => !x.ok).map((x) => `${x.item}: ${x.note}`).join("\n")))).output;
    } catch (e) {
      if (e instanceof CancelledError || e instanceof BudgetAbort) throw e;
    }
    if (!a2) choice = { ...a1, attempt: 1, attempts: 2, passed: false, flagged: true, reason: "failed the check; the regeneration failed", productOk: p1 };
    else {
      const c2 = await runCheck(ctx, s, a2, 2).catch((e) => {
        if (e instanceof CancelledError || e instanceof BudgetAbort) throw e;
        return null;
      });
      const p2 = c2 ? productOk(c2.items) : undefined;
      if (c2?.pass) choice = { ...a2, attempt: 2, attempts: 2, passed: true, flagged: false, reason: "the regeneration passed every check", productOk: true };
      // a wrong product is the worst failure: when only one attempt has the right product, it is kept without asking
      else if (c2 && p1 !== p2) {
        const b = !!p2;
        choice = { ...(b ? a2 : a1), attempt: b ? 2 : 1, attempts: 2, passed: false, flagged: true, productOk: true, reason: `both attempts failed a check; kept ${b ? "B (attempt 2)" : "A (attempt 1)"}, the one whose product matches the references` };
      } else {
        const compare = (s.compare ?? []).slice(0, 6);
        const prompt = P.pickPrompt(s.what, s.spec, s.items, compare.map((c) => c.label ?? "reference"));
        const pick = await step(ctx, { key: `${s.prefix}:pick`, step: "pick", item: s.item, attempt: 2, vendor: ctx.cfg.vendors.script, model: ctx.cfg.models.script, prompt, estUsd: textEst(ctx, 6000, 300) }, (id) =>
          structured(ctx, id, "director_pick", prompt, pickSchema, [readImage(a1, "attempt A"), readImage(a2, "attempt B"), ...compare], { items: s.items }),
        ).catch((e) => {
          if (e instanceof CancelledError || e instanceof BudgetAbort) throw e;
          return null;
        });
        const b = pick?.output.better === "B";
        const chosen = b ? a2 : a1;
        const pOk = b ? p2 : p1;
        choice = {
          ...chosen,
          attempt: b ? 2 : 1,
          attempts: 2,
          passed: false,
          flagged: true,
          productOk: pOk,
          reason: `${pOk === false ? "the product is wrong in both attempts; " : ""}${pick ? `both attempts failed a check; picked ${b ? "B (attempt 2)" : "A (attempt 1)"}: ${pick.output.reason}` : "both attempts failed a check; kept attempt 1"}`,
        };
      }
    }
  }
  const out: Choice = { kind: s.kind, refKind: s.refKind, source: "generated", ...choice! };
  await step(ctx, { key: choiceKey, step: "choice", item: s.item, attempt: out.attempt }, async () => ({ output: out }));
  return out;
}

// ------------------------------------------------------------------ step 1: script

function uploads(b: Brief) {
  const a = b.assets ?? {};
  return { product: a.product?.images ?? [], characters: a.characters?.images ?? [], locations: a.locations?.images ?? [] };
}
const uploadImg = (a: AssetImage): Img => ({ path: a.path, mime: a.mime });

async function doScript(ctx: Ctx): Promise<DirectorScript> {
  const up = uploads(ctx.brief);
  const planPrompt = P.scriptPrompt(ctx.brief, ctx.cfg.style, ctx.cfg.shotSec, { product: up.product.length, characters: up.characters.length, locations: up.locations.length }, "plan");
  const images = [
    ...up.product.map((x) => readImage(uploadImg(x), "client product photo")),
    ...up.characters.map((x, i) => readImage(uploadImg(x), `client character photo ${i + 1}`)),
    ...up.locations.map((x, i) => readImage(uploadImg(x), `client location photo ${i + 1}`)),
  ];
  // runs made before the timing review stored the final script under "script" directly
  const done = stepOutput<DirectorScript>(ctx.runId, "script");
  if (done) return done.output;
  const mockCtx = { product: ctx.brief.product, storyboard: ctx.brief.direction?.storyboard ?? "", durationSec: ctx.brief.durationSec, range: ctx.cfg.shotSec, uploads: { characters: up.characters.length, locations: up.locations.length } };
  const budget = adBudget(ctx.brief);
  // Claude cannot take the whole script as one schema (the grammar is too large), so it is asked twice:
  // call 1 writes the plan (story, storyboard beats, product, cast, places), call 2 writes the shots from that plan.
  // What Claude writes (string lists, plain-string enums) is merged, parsed back into the stored shape and snapped
  // by normalizeScript(), and validated by directorScriptSchema.
  const warnings: string[] = [];
  const toScript = (plan: DirectorPlanWire, shots: DirectorShotsWire) => {
    const sc = directorScriptSchema.parse(normalizeScript({ ...plan, shots: shots.shots }, ctx.cfg.shotSec, undefined, warnings));
    return sc;
  };
  const planned = await step(ctx, { key: "script:plan", step: "script", vendor: ctx.cfg.vendors.script, model: ctx.cfg.models.script, prompt: planPrompt, estUsd: textEst(ctx, 5000, 3500) }, (id) =>
    structured(ctx, id, "director_plan", planPrompt, directorPlanWireSchema, images, mockCtx),
  );
  const prompt = P.scriptPrompt(ctx.brief, ctx.cfg.style, ctx.cfg.shotSec, { product: up.product.length, characters: up.characters.length, locations: up.locations.length }, "shots", planned.output);
  const draft = await step(ctx, { key: "script:draft", step: "script", vendor: ctx.cfg.vendors.script, model: ctx.cfg.models.script, prompt, estUsd: textEst(ctx, 6500, 7000) }, async (id) => {
    const res = await structured(ctx, id, "director_script", prompt, directorShotsWireSchema, images, mockCtx);
    return { ...res, output: toScript(planned.output, res.output) };
  });
  // step 1b: real-time timing and storyboard coverage. One revision by the director (the shots again) if its draft breaks them
  let script = draft.output;
  const storyboard = ctx.brief.direction?.storyboard ?? "";
  // timing and storyboard coverage are both fixed by the one revision pass (no extra model call to find the issues)
  const check = (sc: DirectorScript) => [...timingIssues(sc, budget), ...coverageIssues(sc, storyboard)];
  const issues = check(script);
  if (issues.length) {
    const rp = P.revisePrompt(prompt, { shots: scriptToWire(script).shots }, issues);
    const revised = await step(ctx, { key: "script:revise", step: "script", attempt: 2, vendor: ctx.cfg.vendors.script, model: ctx.cfg.models.script, prompt: rp, estUsd: textEst(ctx, 13000, 7000) }, async (id) => {
      warnings.length = 0; // only the entries skipped in the script that is used are reported
      const res = await structured(ctx, id, "director_script", rp, directorShotsWireSchema, images, mockCtx);
      return { ...res, output: toScript(planned.output, res.output) };
    }).catch(nonFatal);
    if (revised) script = revised.output;
  }
  const remaining = check(script);
  const { squeezed, ...final } = enforceTiming(script, ctx.cfg.shotSec, budget);
  const overrun = storyOverrun(script, budget);
  const r = await step(ctx, { key: "script", step: "scriptfinal", item: null }, async () => ({
    output: { ...final, timing: { draftIssues: issues, afterRevision: remaining, enforced: timingIssues(script, budget).length > 0, squeezed, overrun }, warnings },
  }));
  // the ad's length is a hard limit: a story that cannot fit stops here, before any image or video is paid for.
  // The script is stored, so Resume skips this check and goes ahead with the squeezed shots.
  if (overrun) throw new Error(overrunMessage(overrun, script.storyboardBeats));
  return r.output;
}

// ------------------------------------------------------------------ step 2 + 3: references and check A

export interface RefSet {
  characters: Record<string, Choice>;
  locations: Record<string, Choice>;
  /** close views of a location's spots, keyed "locationId:spotId", made from the wide plate; absent on older runs */
  spots?: Record<string, Choice>;
  props: Record<string, Choice>;
  /** the main product image (the client's first photo, or the generated reference) */
  product: Choice;
  /** every product view used as a reference, main one first (up to MAX_PRODUCT_VIEWS client photos); absent on older runs */
  productViews?: Choice[];
  sheets: Record<string, { sheet: string; keyFeatures: string[] }>;
}

/** How many of the client's product photos go to the image and video models and the checks. */
export const MAX_PRODUCT_VIEWS = 3;

/** The product reference images, labelled "the product: name (view k of n)" when there are several. */
function productRefs(s: DirectorScript, refs: Pick<RefSet, "product" | "productViews">, max = MAX_PRODUCT_VIEWS): VideoImage[] {
  const views = (refs.productViews?.length ? refs.productViews : [refs.product]).slice(0, max);
  return views.map((v, k) => readImage(v, views.length > 1 ? `the product: ${s.product.name} (view ${k + 1} of ${views.length})` : `the product: ${s.product.name}`));
}

/** The close view of the spot a shot is filmed at, labelled as a location so the video model keeps that set. */
function spotRef(s: DirectorScript, refs: Pick<RefSet, "spots">, shot: ScriptShot): VideoImage | null {
  const v = shot.spotId ? refs.spots?.[`${shot.locationId}:${shot.spotId}`] : undefined;
  const sp = s.locations.find((l) => l.id === shot.locationId)?.spots?.find((x) => x.id === shot.spotId);
  return v ? readImage(v, `the location, close view: ${sp?.name ?? shot.spotId}`) : null;
}

async function uploadChoice(ctx: Ctx, key: string, refKind: RefKind, item: string, img: AssetImage): Promise<Choice> {
  const out: Choice = { kind: "reference", refKind, path: img.path, mime: img.mime || mimeOf(img.path), source: "upload", attempt: 0, attempts: 0, passed: true, flagged: false, reason: "the client's photo (hard reference, not regenerated)" };
  const r = await step(ctx, { key, step: "choice", item }, async () => ({ output: out }));
  return r.output;
}

async function doReferences(ctx: Ctx, s: DirectorScript): Promise<RefSet> {
  const up = uploads(ctx.brief);
  const style = ctx.cfg.style;
  const limit = pLimit(3);
  const usedLocs = s.locations.filter((l) => s.shots.some((sh) => sh.locationId === l.id));
  const heroProps = s.props.filter((p) => p.hero && s.shots.some((sh) => sh.propIds.includes(p.id)));

  const chars = s.characters.map((c, i) =>
    limit(async () => {
      const prefix = `ref:character:${c.id}`;
      const choice = up.characters[i]
        ? await uploadChoice(ctx, `${prefix}:choice`, "character", c.id, up.characters[i])
        : await generateChecked(ctx, { prefix, kind: "reference", refKind: "character", item: c.id, what: `the character reference sheet of ${c.name}`, spec: `${c.name}, ${c.role}. ${c.appearance}. Wardrobe: ${c.wardrobe}.`, items: characterChecklist(s, c.id, style), prompt: P.characterRefPrompt(c, style), refs: [] });
      // text character sheet, written from the chosen image (for video models that refuse faces)
      const prompt = P.characterSheetPrompt(c);
      const sheet = await step(ctx, { key: `sheet:${c.id}`, step: "sheet", item: c.id, vendor: ctx.cfg.vendors.script, model: ctx.cfg.models.script, prompt, estUsd: textEst(ctx, 2500, 600) }, (id) =>
        structured(ctx, id, "director_sheet", prompt, characterSheetSchema, [readImage(choice, `reference of ${c.name}`)], { name: c.name }),
      );
      return [c.id, choice, sheet.output] as const;
    }),
  );
  const product = limit(() =>
    up.product[0]
      ? uploadChoice(ctx, "ref:product:product:choice", "product", "product", up.product[0])
      : generateChecked(ctx, { prefix: "ref:product:product", kind: "reference", refKind: "product", item: "product", what: `the product reference of ${s.product.name}`, spec: `${s.product.name}. ${s.product.description}`, items: productChecklist(s, style), prompt: P.productRefPrompt(s, style), refs: [] }),
  );
  // the client's other product photos (other angles): hard references too, used as they are
  const moreViews = up.product.slice(1, MAX_PRODUCT_VIEWS).map((img, k) => uploadChoice(ctx, `ref:product:view${k + 2}:choice`, "product", `product-view${k + 2}`, img));
  const locs = usedLocs.map((l) =>
    limit(async () => {
      const i = s.locations.findIndex((x) => x.id === l.id);
      const prefix = `ref:location:${l.id}`;
      const choice = up.locations[i]
        ? await uploadChoice(ctx, `${prefix}:choice`, "location", l.id, up.locations[i])
        : await generateChecked(ctx, { prefix, kind: "reference", refKind: "location", item: l.id, what: `the location plate of ${l.name}`, spec: `${l.name}. ${l.description}. ${l.timeOfDay}.`, items: locationChecklist(s, l.id, style), prompt: P.locationRefPrompt(l, style), refs: [] });
      // a close view of every spot a shot is filmed at, made from the wide plate (and checked against it) so the set
      // stays the same: one wide view left the video model guessing what the fridge looks like up close (2026-12-08)
      const wide = readImage(choice, `the wide view of ${l.name}`);
      const used = (l.spots ?? []).filter((sp) => s.shots.some((sh) => sh.locationId === l.id && sh.spotId === sp.id));
      const views = await Promise.all(
        used.map(async (sp) => {
          const v = await generateChecked(ctx, { prefix: `ref:spot:${l.id}:${sp.id}`, kind: "reference", refKind: "location", item: `${l.id}:${sp.id}`, what: `the close view of ${sp.name} in ${l.name}`, spec: `${sp.name} in ${l.name}: ${sp.view}`, items: spotChecklist(s, l.id, sp.id, style), prompt: P.spotRefPrompt(l, sp, style), refs: [wide], compare: [wide] });
          return [`${l.id}:${sp.id}`, v] as const;
        }),
      );
      return [l.id, choice, views] as const;
    }),
  );
  const props = heroProps.map((p) =>
    limit(async () => {
      // a prop often holds the product (a crate of it, the last pack on a shelf): make and check it against every product view
      const main = await product;
      const views = productRefs(s, { product: main, productViews: [main, ...(await Promise.all(moreViews))] });
      const choice = await generateChecked(ctx, { prefix: `ref:prop:${p.id}`, kind: "reference", refKind: "prop", item: p.id, what: `the prop reference of ${p.name}`, spec: `${p.name}. ${p.description}.`, items: propChecklist(s, p.id, style), prompt: P.propRefPrompt(p, s, style), refs: views, compare: views });
      return [p.id, choice] as const;
    }),
  );
  // wait for EVERY reference job before failing, so no paid call is still running when the run stops
  await Promise.allSettled([...chars, product, ...moreViews, ...locs, ...props]);
  const [c, pr, mv, l, pp] = await Promise.all([settle(chars), product, settle(moreViews), settle(locs), settle(props)]);
  return {
    characters: Object.fromEntries(c.map(([id, ch]) => [id, ch])),
    sheets: Object.fromEntries(c.map(([id, , sh]) => [id, sh])),
    product: pr,
    productViews: [pr, ...mv],
    locations: Object.fromEntries(l.map(([id, ch]) => [id, ch])),
    spots: Object.fromEntries(l.flatMap(([, , v]) => v)),
    props: Object.fromEntries(pp),
  };
}

/** Like Promise.all, but waits for every item before throwing (so no paid call is left running unseen). */
async function settle<T>(items: Promise<T>[]): Promise<T[]> {
  const res = await Promise.allSettled(items);
  const bad = res.find((r) => r.status === "rejected") as PromiseRejectedResult | undefined;
  if (bad) throw bad.reason;
  return res.map((r) => (r as PromiseFulfilledResult<T>).value);
}

// step 4, the shot breakdown, is gone (2026-12-08): the panel captions and the take prompts are written by code
// from the script, so no planning call rewrites the plan a second time.

// ------------------------------------------------------------------ step 5 + 6: keyframes and check B

function shotRefs(s: DirectorScript, shot: ScriptShot, refs: RefSet): VideoImage[] {
  const out: VideoImage[] = [];
  const loc = refs.locations[shot.locationId];
  const l = s.locations.find((x) => x.id === shot.locationId);
  const spot = spotRef(s, refs, shot);
  if (spot) out.push(spot);
  if (loc) out.push(readImage(loc, `the location: ${l?.name ?? shot.locationId}`));
  for (const id of shot.characterIds) {
    const c = s.characters.find((x) => x.id === id);
    if (refs.characters[id]) out.push(readImage(refs.characters[id], `the person: ${c?.name ?? id}`));
  }
  if (shot.productVisible) out.push(...productRefs(s, refs));
  for (const pid of shot.propIds) {
    const p = s.props.find((x) => x.id === pid);
    if (refs.props[pid]) out.push(readImage(refs.props[pid], `the prop: ${p?.name ?? pid}`));
  }
  return out;
}

/** Panels per storyboard sheet (a 3 x 3 grid). */
export const PANELS_PER_SHEET = 9;

/** Reference images for a storyboard sheet: each person, the main product view and each place in those shots (at most 6). */
function boardRefs(s: DirectorScript, shots: ScriptShot[], refs: RefSet): VideoImage[] {
  const out: VideoImage[] = [];
  for (const id of [...new Set(shots.flatMap((x) => x.characterIds))])
    if (refs.characters[id]) out.push(readImage(refs.characters[id], `the person: ${s.characters.find((c) => c.id === id)?.name ?? id}`));
  if (shots.some((x) => x.productVisible)) out.push(...productRefs(s, refs, 1));
  for (const id of [...new Set(shots.map((x) => x.locationId))])
    if (refs.locations[id]) out.push(readImage(refs.locations[id], `the location: ${s.locations.find((l) => l.id === id)?.name ?? id}`));
  // the spots' close views last: the wide view already places them; with a big cast they are the first to go
  const seenSpot = new Set<string>();
  for (const sh of shots) {
    const v = spotRef(s, refs, sh);
    if (v && !seenSpot.has(`${sh.locationId}:${sh.spotId}`)) {
      seenSpot.add(`${sh.locationId}:${sh.spotId}`);
      out.push(v);
    }
  }
  return out.slice(0, 8);
}

/**
 * A storyboard panel drawn on its own, for a human's "new panel" note: same sketch style (the sheet is attached),
 * checked once and never regenerated (it is only a guide).
 */
function panelSpec(ctx: Ctx, s: DirectorScript, refSet: RefSet, shot: ScriptShot, i: number, prefix: string, extra = ""): CheckedSpec {
  const refs = shotRefs(s, shot, refSet).slice(0, 5);
  const sheet = stepOutput<Choice>(ctx.runId, `keyframe:board:${Math.floor(i / PANELS_PER_SHEET) + 1}:choice`)?.output;
  const grid = { rows: 1, cols: 1 };
  return {
    prefix,
    kind: "keyframe",
    item: shot.id,
    what: `the storyboard panel of shot ${shot.id}`,
    spec: shotSpec(s, shot),
    items: storyboardChecklist(s, [shot], grid, 1).filter((x) => !x.startsWith("Exactly")),
    prompt: P.storyboardPanelPrompt(s, shot) + extra,
    refs: sheet ? [readImage(sheet, "the storyboard sheet (drawing style only)"), ...refs] : refs,
    compare: refs,
    regenerate: false,
  };
}

/**
 * Step 5: the storyboard. The whole ad is drawn on one sheet (up to 9 numbered panels, one per shot, in sketch
 * style) in a single image call, checked, regenerated once if it fails, and cut into panels by code. Each panel
 * is stored as its shot's keyframe (key `keyframe:<shot>:choice`), so the video step, re-rolls and re-runs use it
 * as before. The video model gets panels only as a loose guide (the user's rule).
 */
async function doStoryboard(ctx: Ctx, s: DirectorScript, refs: RefSet): Promise<Record<string, Choice>> {
  const out: Record<string, Choice> = {};
  let firstSheet: Choice | null = null;
  for (let start = 0; start < s.shots.length; start += PANELS_PER_SHEET) {
    const shots = s.shots.slice(start, start + PANELS_PER_SHEET);
    const n = start / PANELS_PER_SHEET + 1;
    const grid = P.boardGrid(shots.length);
    const r = boardRefs(s, shots, refs);
    const sheet = await generateChecked(ctx, {
      prefix: `keyframe:board:${n}`,
      kind: "keyframe",
      item: `board${n}`,
      what: `storyboard sheet ${n} (panels ${start + 1}-${start + shots.length})`,
      spec: shots.map((sh) => shotSpec(s, sh)).join("\n\n"),
      items: storyboardChecklist(s, shots, grid, start + 1),
      prompt: P.storyboardSheetPrompt(s, shots, start + 1, ctx.brief.aspectRatio, s.shots.length),
      // a later sheet copies the drawing style of the first
      refs: firstSheet ? [readImage(firstSheet, "storyboard sheet 1 (match its drawing style)"), ...r].slice(0, 6) : r,
      compare: r,
    });
    firstSheet ??= sheet;
    // cut once per sheet choice; panels already stored (a resumed run) are kept
    const missing = shots.filter((sh) => !stepOutput<Choice>(ctx.runId, `keyframe:${sh.id}:choice`));
    let names: string[] = [];
    try {
      names = missing.length ? splitPanels(sheet.path, grid.rows, grid.cols, shots.length) : [];
    } catch {
      // no ffmpeg: every shot gets the whole sheet (its prompt names the shot's panel)
      names = shots.map(() => sheet.path);
    }
    for (const [j, sh] of shots.entries()) {
      const key = `keyframe:${sh.id}:choice`;
      const done = stepOutput<Choice>(ctx.runId, key)?.output;
      if (done) {
        out[sh.id] = done;
        continue;
      }
      const panel: Choice = {
        kind: "keyframe",
        source: "storyboard",
        path: names[j],
        mime: sheet.mime,
        attempt: sheet.attempt,
        attempts: sheet.attempts,
        passed: sheet.passed,
        flagged: sheet.flagged,
        reason: `panel ${start + j + 1} of storyboard sheet ${n}${sheet.passed ? "" : `; the sheet: ${sheet.reason}`}`,
      };
      await step(ctx, { key, step: "choice", item: sh.id, attempt: panel.attempt }, async (id) => {
        addArtifact(id, "image", sh.id, panel.path, panel.mime, { label: `storyboard panel ${start + j + 1}` });
        return { output: panel };
      });
      out[sh.id] = panel;
    }
  }
  return out;
}

// ------------------------------------------------------------------ step 7: video

interface VideoInputs {
  label: string;
  references: VideoImage[];
  /** true when no image of a person is sent, so the prompt must carry each person's look in words */
  needsIdentityText: boolean;
}

/** Most reference images sent with one clip. */
const MAX_VIDEO_REFS = 8;

/**
 * Inputs to try for one clip, best first. The keyframe is never the clip's forced first frame (the user's rule,
 * 2026-12-06: forcing it looks AI-made and makes cuts jump): it goes in as a labelled composition guide among the
 * references. A step only runs when the vendor refused an input image (Seedance refuses realistic faces):
 * guide + people + product + place -> images without people -> text only.
 * `things` are the product views and the place, most important first; `boards` the scene's other set-ups.
 */
export function videoLadder(guide: VideoImage | null, people: VideoImage[], things: VideoImage[], boards: VideoImage[] = []): VideoInputs[] {
  // the guide and the storyboard frames may show people, so they go only with the rung that may show people.
  // When there are more images than fit, every person is kept first (a person with no reference is invented,
  // differently in every take), then the product and the place, the guide, the storyboard frames.
  const keep = new Set([...people, ...things, ...(guide ? [guide] : []), ...boards].slice(0, MAX_VIDEO_REFS));
  const all = [...(guide ? [guide] : []), ...things, ...people, ...boards].filter((x) => keep.has(x));
  const list: VideoInputs[] = [];
  if (guide || people.length || boards.length) list.push({ label: guide ? "references + keyframe as a guide" : "people + product references", references: all, needsIdentityText: false });
  if (things.length) list.push({ label: "references without people", references: things.slice(0, MAX_VIDEO_REFS), needsIdentityText: true });
  list.push({ label: "text only", references: [], needsIdentityText: true });
  return list;
}

export interface ClipOutput {
  path: string;
  seconds: number;
  inputs: string;
  refused: string[];
  /** set on the chosen clip after the video check (step 7b) */
  passed?: boolean;
  flagged?: boolean;
  reason?: string;
  checkItems?: { item: string; ok: boolean; note: string }[];
  /** false when the video check found the product wrong in the chosen take */
  productOk?: boolean;
}

/**
 * keyframe null: the clip is made from the references only (used when the keyframe itself is wrong).
 * A keyframe whose check found the product wrong is left out too: the product comes from the product photos.
 */
async function makeClip(ctx: Ctx, s: DirectorScript, refs: RefSet, shot: ScriptShot, basePrompt: string, keyframe: Choice | null, prefix: string, boards: VideoImage[] = [], review?: Review): Promise<ClipOutput> {
  const people = shot.characterIds.filter((id) => refs.characters[id]).map((id) => readImage(refs.characters[id], `the person: ${s.characters.find((c) => c.id === id)?.name ?? id}`));
  // the reviewer's images come first: they correct something the other references got wrong
  const things: VideoImage[] = [...(review?.refs ?? [])];
  if (shot.productVisible) things.push(...productRefs(s, refs));
  // the close view of the take's spot first: it shows the set from where the camera works; the wide view places it
  const spot = spotRef(s, refs, shot);
  if (spot) things.push(spot);
  const loc = refs.locations[shot.locationId];
  if (loc) things.push(readImage(loc, "the location"));
  const guide = keyframe && keyframe.productOk !== false ? readImage(keyframe, `composition guide for the opening of ${shot.id}: a storyboard sketch (framing and staging only; not a frame to copy, not a drawing style)`) : null;
  const ladder = videoLadder(guide, people, things, boards);
  const takeShots = unitShots(s, shot);
  // the prompt's REFERENCES section names the images really sent; a person with no image is described in words
  const ownList = basePrompt.includes(REFERENCES_SLOT);
  const refused: string[] = [];
  const a = getAdapter(ctx.cfg.vendors.video);
  for (let k = 0; k < ladder.length; k++) {
    const inp = ladder[k];
    const prompt = ownList ? fillReferences(basePrompt, ctx.cfg.vendors.video, inp.references, s, takeShots, refs.sheets) : basePrompt;
    try {
      const r = await step(ctx, { key: `${prefix}:${k + 1}`, step: "video", item: shot.id, attempt: k + 1, vendor: ctx.cfg.vendors.video, model: ctx.cfg.models.video, prompt, estUsd: a.estimateCost("video", { seconds: shot.durationSec }) }, async (id) => {
        const res = await a.generateVideo({ prompt, aspectRatio: ctx.brief.aspectRatio, durationSec: shot.durationSec, references: inp.references, refsInPrompt: ownList, signal: ctx.signal, ctx: { runId: ctx.runId, nodeId: id } });
        const name = saveMedia(res.bytes, res.mime);
        addArtifact(id, "video", shot.id, name, res.mime, { inputs: inp.label, refused: [...refused] });
        return { output: { path: name, seconds: res.seconds, inputs: inp.label, refused: [...refused] } as ClipOutput, costUsd: res.costUsd, mock: res.mock };
      });
      return r.output;
    } catch (e) {
      if (!(e instanceof RefusalError) || !INPUT_IMAGE_REFUSAL.test(e.message) || k === ladder.length - 1) throw e;
      refused.push(inp.label);
    }
  }
  throw new Error("unreachable");
}

/** The shots filmed in a unit: a scene's shots, or the shot itself. */
const unitShots = (s: DirectorScript, u: ScriptShot): ScriptShot[] =>
  (u as Scene).shotIds?.length ? (u as Scene).shotIds.map((id) => s.shots.find((x) => x.id === id)).filter((x): x is ScriptShot => !!x) : [u];

/** People, product and place references of a clip, for the video check. */
function clipRefs(s: DirectorScript, refs: RefSet, u: ScriptShot): VideoImage[] {
  const out: VideoImage[] = [];
  // the product views first: they are what the strict PRODUCT items are judged against
  if (u.productVisible) out.push(...productRefs(s, refs));
  for (const id of u.characterIds) if (refs.characters[id]) out.push(readImage(refs.characters[id], `the person: ${s.characters.find((c) => c.id === id)?.name ?? id}`));
  const spot = spotRef(s, refs, u);
  if (spot) out.push(spot);
  if (refs.locations[u.locationId]) out.push(readImage(refs.locations[u.locationId], "the location"));
  return out.slice(0, 8);
}

/** At most `n` items, evenly spread from the first to the last (all of them when there are no more than `n`). */
export function spreadFrames<T>(xs: T[], n: number): T[] {
  if (xs.length <= n) return xs;
  return Array.from({ length: n }, (_, i) => xs[Math.round((i * (xs.length - 1)) / (n - 1))]);
}

/** Frame width for the video check of clips that show the product (others use clipFrames' 320 px). */
const PRODUCT_CHECK_WIDTH = 640;

/** Step 7b: the script model checks frames sampled through the clip against the references. null = could not check. */
async function videoCheck(ctx: Ctx, s: DirectorScript, refs: RefSet, u: ScriptShot, clip: ClipOutput, attempt: number, prefix: string, review?: Review) {
  // a product shot is checked on larger frames, so its logo and label can be compared at all (fewer of them, for cost)
  // the frames are spread over the WHOLE clip: taking the first 24 at 2 fps hid the last 3 s of a 15 s take (Coke run e48a5e2c)
  const frames = u.productVisible ? spreadFrames(await clipFrames(clip.path, 2, PRODUCT_CHECK_WIDTH), 24) : spreadFrames(await clipFrames(clip.path, 2), 30);
  if (!frames.length) return null;
  const items = [...videoChecklist(s, u, ctx.cfg.style), ...(review?.items ?? [])];
  const compare = [...(review?.compare ?? []), ...clipRefs(s, refs, u)].slice(0, 6);
  const prompt = P.videoCheckPrompt(`the clip of ${u.id}`, items, frames.map((f) => f.t), compare.map((c) => c.label ?? "reference"));
  const r = await step(ctx, { key: `${prefix}:check:${attempt}`, step: "videocheck", item: u.id, attempt, vendor: ctx.cfg.vendors.script, model: ctx.cfg.models.script, prompt, estUsd: textEst(ctx, 6000, 900) }, (id) =>
    structured(ctx, id, "director_check", prompt, checkSchema, [...frames.map((f) => ({ bytes: f.bytes, mime: "image/jpeg", label: `t=${f.t.toFixed(1)}s` })), ...compare], { items, attempt }),
  );
  const out = items.map((item, i) => r.output.items[i] ?? { item, ok: false, note: "not answered" });
  return { items: out, fix: r.output.fix, pass: out.every((x) => x.ok) };
}

type TakeCheck = { items: { item: string; ok: boolean; note: string }[]; pass: boolean } | null;

/**
 * Which of two checked takes to keep: 1 or 2. A take that passes wins; then the take whose product matches
 * the references (a wrong product is the worst failure); then the one with more items right; a tie keeps the first.
 */
export function pickTake(k1: TakeCheck, k2: TakeCheck): 1 | 2 {
  if (!k2) return 1;
  if (k2.pass) return 2;
  if (!k1) return 2;
  const p1 = productOk(k1.items);
  const p2 = productOk(k2.items);
  if (p1 !== p2) return p2 ? 2 : 1;
  const score = (k: NonNullable<TakeCheck>) => k.items.filter((x) => x.ok).length;
  return score(k2) > score(k1) ? 2 : 1;
}

function nonFatal(e: unknown): null {
  if (e instanceof CancelledError || e instanceof BudgetAbort) throw e;
  return null;
}

/** What a reviewer's note adds to a scene's redo: reference images for the video model, check items, images for the checker. */
export interface Review {
  refs: VideoImage[];
  items: string[];
  compare: VideoImage[];
}

/** Reviewer images that apply to a unit: its own notes' images, and every note image marked "every scene". Newest first, at most 2. */
export function reviewerRefs(notes: { shotId: string; createdAt: number; detail: NoteDetail }[], unitId: string): NoteRef[] {
  return notes
    .filter((n) => n.detail.ref && (n.detail.ref.scope === "all" || n.shotId === unitId))
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((n) => n.detail.ref!)
    .slice(0, 2);
}

/** The Review for a redo from one note. */
/** The Review for a scene's redo from its notes (all of the scene's open notes, in the order they were written). */
function reviewFor(ctx: Ctx, notes: { id: string; text: string; detail: NoteDetail }[], unitId: string): Review {
  const all = getDb()
    .select()
    .from(directorNotes)
    .where(eq(directorNotes.runId, ctx.runId))
    .all()
    .map((n) => ({ ...n, detail: (JSON.parse(n.detail || "{}") ?? {}) as NoteDetail }));
  const label = (r: NoteRef) => `${r.label} (a reference from the reviewer: it must look exactly like this)`;
  const refs = reviewerRefs(all, unitId).map((r) => readImage({ path: r.path, mime: r.mime }, label(r)));
  const marked = notes.filter((n) => n.detail.framePath);
  const items = notes.map((note) => {
    const where = P.noteWhere(note.detail);
    const k = marked.indexOf(note);
    const frame = k < 0 ? "" : `; compare with the reviewer's marked frame${marked.length > 1 ? ` ${k + 1}` : ""}, where the red box shows the problem`;
    return `REVIEWER'S FIX${where ? ` (${where} in the last version)` : ""}: ${note.text}. It is fixed in this clip${frame}`;
  });
  const compare = [
    // at most 3 marked frames, so the references still fit beside them
    ...marked.slice(0, 3).map((n, k) => readImage({ path: n.detail.framePath!, mime: "image/jpeg" }, `the reviewer's marked frame${marked.length > 1 ? ` ${k + 1}` : ""} of the LAST version (the red box shows what was wrong; the new clip must not repeat it)`)),
    ...refs,
  ];
  return { refs, items, compare };
}

/**
 * One clip with the user's check rule: make it, check its frames against the references; on a fail make
 * it once more with the fix and keep the better of the two (flagged if neither passed).
 */
async function checkedClip(ctx: Ctx, s: DirectorScript, refs: RefSet, u: ScriptShot, prompt: string, keyframe: Choice | null, prefix: string, boards: VideoImage[] = [], review?: Review): Promise<ClipOutput> {
  const choiceKey = `${prefix}:clipchoice`;
  const done = stepOutput<ClipOutput>(ctx.runId, choiceKey);
  if (done) return done.output;
  const c1 = await makeClip(ctx, s, refs, u, prompt, keyframe, `${prefix}:a1`, boards, review);
  const k1 = await videoCheck(ctx, s, refs, u, c1, 1, prefix, review).catch(nonFatal);
  let chosen: ClipOutput = c1;
  let check = k1;
  let reason = !k1
    ? "not checked (no frames or the check failed)"
    : k1.pass
      ? "passed the video check"
      : ctx.cfg.retryVideo
        ? "failed the video check"
        : "failed the video check; no automatic re-take: review it and add a note to re-roll it";
  // the user's rule (2026-12-08): a failed take is NOT re-made automatically; the human review decides
  if (k1 && !k1.pass && ctx.cfg.retryVideo && ctx.cfg.maxRegenerations >= 1) {
    const fix = k1.fix || k1.items.filter((x) => !x.ok).map((x) => `${x.item}: ${x.note}`).join("\n");
    const c2 = await makeClip(ctx, s, refs, u, prompt + P.fixLine(fix), keyframe, `${prefix}:a2`, boards, review).catch(nonFatal);
    const k2 = c2 ? await videoCheck(ctx, s, refs, u, c2, 2, prefix, review).catch(nonFatal) : null;
    const better = pickTake(k1, k2);
    if (c2 && better === 2) {
      chosen = c2;
      check = k2;
      reason = k2?.pass ? "the regeneration passed the video check" : `both takes failed the video check; kept the regeneration (${productOk(k2!.items) && !productOk(k1.items) ? "its product matches" : "more items right"})`;
    } else reason = c2 ? `both takes failed the video check; kept the first (${k2 && productOk(k1.items) && !productOk(k2.items) ? "its product matches" : "more items right"})` : "failed the video check; the regeneration failed";
  }
  const productWrong = !!check && !productOk(check.items);
  if (productWrong) reason = `the product does not match the reference photos; ${reason}`;
  const out: ClipOutput = { ...chosen, passed: !!check?.pass, flagged: !!check && !check.pass, reason, checkItems: check?.items ?? [], productOk: check ? !productWrong : undefined };
  await step(ctx, { key: choiceKey, step: "clipchoice", item: u.id }, async () => ({ output: out }));
  return out;
}

/**
 * The storyboard panels a take gets besides its opening panel (the user's choice): the panels of its own later
 * set-ups, then the last panel of the take before and the first panel of the take after, so the model knows
 * what leads in and out. All are sketches and only a guide. The opening panel goes in separately as the guide.
 */
export function storyboardIds(s: DirectorScript, u: ScriptShot): { id: string; role: "later" | "previous" | "next" }[] {
  const own = (u as Scene).shotIds ?? [u.id];
  const first = s.shots.findIndex((x) => x.id === own[0]);
  const last = s.shots.findIndex((x) => x.id === own[own.length - 1]);
  return [
    ...own.slice(1).map((id) => ({ id, role: "later" as const })),
    ...(first > 0 ? [{ id: s.shots[first - 1].id, role: "previous" as const }] : []),
    ...(last >= 0 && last < s.shots.length - 1 ? [{ id: s.shots[last + 1].id, role: "next" as const }] : []),
  ];
}

function storyboard(s: DirectorScript, u: ScriptShot, kf: (shotId: string) => Choice | undefined): VideoImage[] {
  const n = s.shots.length;
  return storyboardIds(s, u)
    .map(({ id, role }) => {
      const k = kf(id);
      const at = s.shots.findIndex((x) => x.id === id) + 1;
      const sh = s.shots[at - 1];
      const what =
        role === "later"
          ? `later in this take, the set-up of ${id} (${sh?.camera.framing ?? ""})`
          : role === "previous"
            ? `the shot before this take (${id}); for flow only, not in this clip`
            : `the shot after this take (${id}); for flow only, not in this clip`;
      return k ? readImage(k, `storyboard sketch, panel ${at} of ${n}: ${what}`) : null;
    })
    .filter((x): x is VideoImage => !!x)
    .slice(0, 4);
}

/**
 * The prompt sent to the video model for one unit (shot or scene), written by code in the user's 7-part frame
 * (assemble.ts). No model call: the timed beats come from the script's own actionSteps. makeClip fills in the
 * REFERENCES section once the images to send are chosen; fix and note lines are added after.
 */
function unitPrompt(ctx: Ctx, s: DirectorScript, u: ScriptShot): string {
  return takePrompt({ script: s, shots: unitShots(s, u), durationSec: u.durationSec, aspectRatio: ctx.brief.aspectRatio, style: ctx.cfg.style, cameraNote: ctx.brief.direction?.camera });
}

async function doVideos(ctx: Ctx, s: DirectorScript, refs: RefSet, keyframes: Record<string, Choice>) {
  const limit = pLimit(2);
  await settle(
    unitsOf(s, ctx.cfg).map((u) =>
      limit(async () => {
        if (currentClip(ctx.runId, u.id)) return; // already made (resume, or a run made before video checks)
        return checkedClip(ctx, s, refs, u, unitPrompt(ctx, s, u), keyframes[firstShotId(u)] ?? null, `video:${u.id}`, storyboard(s, u, (id) => keyframes[id]));
      }),
    ),
  );
}

// ------------------------------------------------------------------ step 8: stitch

/**
 * The clip used for a shot or scene: the newest checked choice, or for runs made before video checks the
 * newest successful clip. A human re-roll adds a newer one.
 */
export function currentClip(runId: string, item: string): ClipOutput | undefined {
  const rows = getDb()
    .select()
    .from(directorSteps)
    .where(and(eq(directorSteps.runId, runId), inArray(directorSteps.step, ["video", "clipchoice"]), eq(directorSteps.item, item), eq(directorSteps.status, "success")))
    .orderBy(desc(directorSteps.finishedAt))
    .all();
  const choice = rows.find((r) => r.step === "clipchoice");
  // a raw clip newer than the newest choice is an attempt still being checked: use the choice until it is decided
  const row = choice ?? rows[0];
  return row?.output ? (JSON.parse(row.output) as ClipOutput) : undefined;
}

/** The newest chosen keyframe of a shot. */
export function currentKeyframe(runId: string, shotId: string): Choice | undefined {
  const rows = getDb()
    .select()
    .from(directorSteps)
    .where(and(eq(directorSteps.runId, runId), eq(directorSteps.step, "choice"), eq(directorSteps.item, shotId), eq(directorSteps.status, "success")))
    .orderBy(desc(directorSteps.finishedAt))
    .all();
  for (const r of rows) {
    const c = JSON.parse(r.output ?? "null") as Choice | null;
    if (c?.kind === "keyframe") return c;
  }
  return undefined;
}

export interface StitchOutput {
  path: string | null;
  transitions: string[];
  seconds: number;
  /** the closing product shot: "added", "off" or "skipped: why" (absent on older runs) */
  packshot?: string;
  endCard: string;
  error?: string;
  clips: { shotId: string; path: string }[];
}

/** The editor's cut for one clip (keyed by the clip, so a re-rolled clip is watched again). */
export const editKey = (shotId: string, clipPath: string, maxSec: number) => `edit:${shotId}:${clipPath}:max${maxSec.toFixed(1)}`;

/** Each unit's hard maximum on screen: its planned time, scaled so all of them fit the ad's length. */
function unitMax(ctx: Ctx, units: ScriptShot[]): number[] {
  return fitLengths(units.map(screenOf), adBudget(ctx.brief).max);
}

/**
 * Step 8a: the script model watches every clip (frames every 0.25 s) and picks the part to keep, so a
 * shot is never cut off before its action lands. Falls back to the script's plan when ffmpeg is missing
 * or the call fails.
 */
async function doEdits(ctx: Ctx, s: DirectorScript): Promise<void> {
  const limit = pLimit(3);
  const units = unitsOf(s, ctx.cfg);
  const maxes = unitMax(ctx, units);
  await settle(
    units.map((sh, i) =>
      limit(async () => {
        const clip = currentClip(ctx.runId, sh.id);
        if (!clip) return;
        const key = editKey(sh.id, clip.path, maxes[i]);
        if (stepOutput(ctx.runId, key)) return;
        const frames = await clipFrames(clip.path);
        if (!frames.length) return;
        const clipSec = Math.max(clip.seconds || 0, frames.at(-1)!.t + 0.125);
        const prompt = P.editPrompt(sh, units[i - 1] ?? null, units[i + 1] ?? null, frames.map((f) => f.t), clipSec, maxes[i]);
        await step(ctx, { key, step: "edit", item: sh.id, vendor: ctx.cfg.vendors.script, model: ctx.cfg.models.script, prompt, estUsd: textEst(ctx, 3000, 300) }, async (id) => {
          const r = await structured(ctx, id, "director_edit", prompt, editSchema, frames.map((f) => ({ bytes: f.bytes, mime: "image/jpeg", label: `t=${f.t.toFixed(2)}s` })), { editIn: editInOf(sh), screenSec: screenOf(sh) });
          return { ...r, output: cleanSegments(r.output.segments, clipSec, maxes[i], r.output.reason) };
        }).catch((e) => {
          if (e instanceof CancelledError || e instanceof BudgetAbort) throw e;
          // a failed edit is not fatal: the script's planned cut is used
        });
      }),
    ),
  );
}

/** Keeps the editor's pieces sane: in order, inside the clip, not overlapping, at most 3, and within the hard maximum. */
export function cleanSegments(raw: { editIn: number; screenSec: number }[], clipSec: number, maxSec: number, reason: string): EditDecision {
  let segs = [...raw]
    .filter((x) => Number.isFinite(x.editIn) && Number.isFinite(x.screenSec) && x.screenSec > 0)
    .sort((a, b) => a.editIn - b.editIn)
    .slice(0, 3)
    .map((x) => ({ editIn: Math.max(0, Math.min(x.editIn, clipSec - 0.5)), screenSec: x.screenSec }));
  // no overlaps, nothing past the clip end
  for (let k = 0; k < segs.length; k++) {
    const next = segs[k + 1]?.editIn ?? clipSec;
    segs[k].screenSec = Math.max(0, Math.min(segs[k].screenSec, next - segs[k].editIn, clipSec - segs[k].editIn));
  }
  segs = segs.filter((x) => x.screenSec >= 0.4);
  if (!segs.length) segs = [{ editIn: 0, screenSec: Math.min(clipSec, maxSec) }];
  const fitted = fitLengths(segs.map((x) => x.screenSec), maxSec, 0.4);
  segs = segs.map((x, k) => ({ editIn: Math.round(x.editIn * 100) / 100, screenSec: Math.round(fitted[k] * 100) / 100 }));
  return { segments: segs, editIn: segs[0].editIn, screenSec: Math.round(segs.reduce((a, x) => a + x.screenSec, 0) * 100) / 100, reason };
}

/** The cut used for a shot: the editor's decision for its current clip, else the script's plan. */
function cutFor(runId: string, sh: ScriptShot, clip: ClipOutput, maxSec: number): { trimIn: number; trimSec: number }[] {
  const e = stepOutput<EditDecision>(runId, editKey(sh.id, clip.path, maxSec))?.output;
  if (e?.segments?.length) return e.segments.map((x) => ({ trimIn: x.editIn, trimSec: x.screenSec }));
  if (e) return [{ trimIn: e.editIn, trimSec: e.screenSec }];
  return [{ trimIn: editInOf(sh), trimSec: Math.min(screenOf(sh), clip.seconds || screenOf(sh)) }];
}

/** Last guard of the length rule: if the cuts still add up to more than the ad may run, shorten each from its end. */
export function fitCuts<T extends { trimIn?: number; trimSec?: number }>(cuts: T[], cap: number): T[] {
  const fitted = fitLengths(cuts.map((c) => c.trimSec ?? 0), cap);
  return cuts.map((c, i) => ({ ...c, trimSec: fitted[i] }));
}

async function doStitch(ctx: Ctx, s: DirectorScript, version: number): Promise<StitchOutput> {
  await doEdits(ctx, s);
  const units = unitsOf(s, ctx.cfg);
  const maxes = unitMax(ctx, units);
  const r = await step(ctx, { key: `stitch:${version}`, step: "stitch", attempt: version }, async (id) => {
    const clips = units.map((sh) => ({ shotId: sh.id, clip: currentClip(ctx.runId, sh.id) }));
    const missing = clips.filter((c) => !c.clip).map((c) => c.shotId);
    if (missing.length) throw new Error(`no clip for shot ${missing.join(", ")}`);
    const used = clips.map((c) => ({ shotId: c.shotId, path: c.clip!.path, seconds: c.clip!.seconds }));
    const st = await stitchWithCuts(
      fitCuts(
        // a unit kept in several pieces is joined by plain cuts (they fall on the take's own internal cuts)
        units.flatMap((sh, i) => {
          const pieces = cutFor(ctx.runId, sh, clips[i].clip!, maxes[i]);
          return pieces.map((pc, k) => ({ name: used[i].path, cutToNext: k === pieces.length - 1 ? sh.cutToNext : ("hard_cut" as const), ...pc }));
        }),
        adBudget(ctx.brief).max,
      ),
      ctx.brief.aspectRatio,
      s.grade ?? "neutral",
    );
    if (!st) return { output: { path: null, transitions: [], seconds: 0, endCard: "skipped: no ffmpeg", error: "ffmpeg is not installed, so the clips could not be joined", clips: used } as StitchOutput };
    let finalPath = st.name;
    // the closing product shot from the client's real photo (its time was taken out of the shots' budget when the run started)
    let packshot = "off";
    if (ctx.brief.packshot) {
      try {
        finalPath = await appendPackshot(finalPath, ctx.brief.packshot, s.grade ?? "neutral");
        packshot = "added";
      } catch (e) {
        packshot = `skipped: ${(e as Error).message}`;
      }
    }
    let endCard = "off";
    const ec = ctx.brief.endCard;
    if (ec?.enabled) {
      const text = endCardText(ec, s.tagline);
      try {
        finalPath = await appendEndCard(finalPath, { logoPath: ec.logo?.path ?? null, text });
        endCard = "added";
      } catch (e) {
        endCard = `skipped: ${(e as Error).message}`;
      }
    }
    addArtifact(id, "video_final", null, finalPath, "video/mp4", { transitions: st.transitions, packshot, endCard });
    return { output: { path: finalPath, transitions: st.transitions, seconds: st.seconds, packshot, endCard, clips: used } as StitchOutput };
  });
  if (r.output.path) setRun(ctx.runId, { finalPath: r.output.path });
  return r.output;
}

function nextStitchVersion(runId: string): number {
  const rows = getDb().select({ k: directorSteps.key }).from(directorSteps).where(and(eq(directorSteps.runId, runId), eq(directorSteps.step, "stitch"), eq(directorSteps.status, "success"))).all();
  return rows.length + 1;
}

// ------------------------------------------------------------------ drive

async function prepare(ctx: Ctx) {
  setPhase(ctx.runId, "script");
  // the reviewer's rewrites of shots (step 9) are laid over the stored script
  const script = applyScriptEdits(await doScript(ctx), ctx.cfg.scriptEdits);
  setPhase(ctx.runId, "references");
  const refs = await doReferences(ctx, script);
  return { script, refs };
}

function finish(runId: string, e: unknown) {
  if (!e) return setRun(runId, { status: "completed", phase: "review", error: null, finishedAt: Date.now() });
  const msg = String((e as Error)?.message ?? e);
  if (e instanceof CancelledError) setRun(runId, { status: "cancelled", error: null, finishedAt: Date.now() });
  else if (e instanceof BudgetAbort) setRun(runId, { status: "aborted_budget", error: msg, finishedAt: Date.now() });
  else setRun(runId, { status: "failed", error: msg.slice(0, 2000), finishedAt: Date.now() });
}

function launch(runId: string, job: (ctx: Ctx) => Promise<void>): void {
  if (state.handles.has(runId)) throw new Error("This run is already running");
  ensureRecorder();
  const ac = new AbortController();
  state.handles.set(runId, ac);
  setRun(runId, { status: "running", error: null, finishedAt: null });
  (async () => {
    let err: unknown = null;
    try {
      await job(loadCtx(runId, ac.signal));
    } catch (e) {
      err = ac.signal.aborted ? new CancelledError() : e;
      if (!(err instanceof CancelledError) && !(err instanceof BudgetAbort)) console.error(`[director ${runId.slice(0, 8)}]`, e);
    } finally {
      state.handles.delete(runId);
      finish(runId, err);
    }
  })();
}

/** Starts (or resumes) a run. Finished steps are never redone. */
export function startDirector(runId: string): void {
  launch(runId, async (ctx) => {
    const { script, refs } = await prepare(ctx);
    setPhase(ctx.runId, "keyframes");
    const keyframes = await doStoryboard(ctx, script, refs);
    setPhase(ctx.runId, "video");
    await doVideos(ctx, script, refs, keyframes);
    setPhase(ctx.runId, "stitch");
    if (!stepOutput(ctx.runId, "stitch:1")) await doStitch(ctx, script, 1);
  });
}

export function cancelDirector(runId: string): boolean {
  const h = state.handles.get(runId);
  if (!h) return false;
  h.abort();
  return true;
}

/**
 * Step 9: a human's note on one shot. Re-makes that shot's clip (and its keyframe when asked) with the
 * note added to the prompt, then re-stitches the ad with the new clip. Other shots are untouched.
 */
export type RerollMode = "keyframe" | "video" | "video-no-keyframe";

/**
 * mode: "keyframe" = new keyframe (checked) and new clip; "video" = new clip from the current keyframe;
 * "video-no-keyframe" = new clip from the references only, no image calls (for a keyframe that is itself wrong).
 */
export function rerollShot(runId: string, noteId: string, mode: RerollMode): void {
  const note = getDb().select().from(directorNotes).where(eq(directorNotes.id, noteId)).get();
  if (!note || note.runId !== runId) throw new Error("Note not found");
  rerollUnit(runId, note.shotId, mode, noteId);
}

/**
 * Makes one scene (or shot) again from the script as it is now (with the reviewer's script edits) and re-stitches.
 * Every open note of the scene goes into the same take (the pressed one always does); with no notes it is a
 * re-roll for a rewritten script alone.
 */
export function rerollUnit(runId: string, unitId: string, mode: RerollMode, pressedNoteId?: string): void {
  const db = getDb();
  const ids = db
    .select()
    .from(directorNotes)
    .where(and(eq(directorNotes.runId, runId), eq(directorNotes.shotId, unitId)))
    .orderBy(directorNotes.createdAt)
    .all()
    .filter((n) => n.id === pressedNoteId || n.status === "open" || n.status === "failed")
    .map((n) => n.id);
  // the keys of this re-roll's steps: by the note when there is one (as before), else by the scene and the time
  const tag = pressedNoteId ?? ids[0] ?? `${unitId}-${Date.now().toString(36)}`;
  const mark = (status: string) => {
    if (ids.length) db.update(directorNotes).set({ status }).where(inArray(directorNotes.id, ids)).run();
  };
  launch(runId, async (ctx) => {
    if (ids.length) db.update(directorNotes).set({ status: "rerolling", rerollKey: `reroll:${tag}` }).where(inArray(directorNotes.id, ids)).run();
    try {
      const { script, refs } = await prepare(ctx);
      setPhase(ctx.runId, "review");
      const unit = unitsOf(script, ctx.cfg).find((x) => x.id === unitId);
      if (!unit) throw new Error(`${unitId} is not a shot or scene of this run`);
      const opener = firstShotId(unit);
      const i = script.shots.findIndex((x) => x.id === opener);
      const shot = script.shots[i];
      // the notes as they are now (one may have been edited since the click)
      const fresh = ids.length
        ? db
            .select()
            .from(directorNotes)
            .where(inArray(directorNotes.id, ids))
            .orderBy(directorNotes.createdAt)
            .all()
            .map((n) => ({ id: n.id, text: n.text, detail: (JSON.parse(n.detail || "{}") ?? {}) as NoteDetail }))
        : [];
      const extra = fresh.length ? P.notesLine(fresh) : "";
      const review = fresh.length ? reviewFor(ctx, fresh, unit.id) : undefined;
      let keyframe: Choice | null | undefined = mode === "video-no-keyframe" ? null : currentKeyframe(ctx.runId, opener);
      if (mode === "keyframe" || keyframe === undefined) keyframe = await generateChecked(ctx, panelSpec(ctx, script, refs, shot, i, `reroll:${tag}:keyframe:${opener}`, extra));
      await checkedClip(ctx, script, refs, unit, unitPrompt(ctx, script, unit) + extra, keyframe, `reroll:${tag}:video:${unit.id}`, storyboard(script, unit, (id) => currentKeyframe(ctx.runId, id)), review);
      await doStitch(ctx, script, nextStitchVersion(ctx.runId));
      mark("rerolled");
    } catch (e) {
      mark("failed");
      throw e;
    }
  });
}

/**
 * Step 9, "Fix scene": what one scene's script, its open notes and the failed checks of its last two takes look
 * like to the director (the input of both calls below).
 */
function fixInput(ctx: Ctx, script: DirectorScript, unitId: string, ask: string) {
  const unit = unitsOf(script, ctx.cfg).find((x) => x.id === unitId);
  if (!unit) throw new Error(`${unitId} is not a scene of this run`);
  const shotIds = (unit as Scene).shotIds ?? [unit.id];
  const shots = shotIds.map((id) => script.shots.find((x) => x.id === id)).filter((x): x is ScriptShot => !!x);
  const first = script.shots.findIndex((x) => x.id === shotIds[0]);
  const last = script.shots.findIndex((x) => x.id === shotIds.at(-1));
  const before = script.shots[first - 1];
  const after = script.shots[last + 1];
  const name = (id: string) => script.characters.find((c) => c.id === id)?.name ?? id;
  const db = getDb();
  const notes = db
    .select()
    .from(directorNotes)
    .where(and(eq(directorNotes.runId, ctx.runId), eq(directorNotes.shotId, unitId)))
    .orderBy(directorNotes.createdAt)
    .all()
    .filter((n) => n.status === "open" || n.status === "failed")
    .map((n) => ({ id: n.id, text: n.text, detail: (JSON.parse(n.detail || "{}") ?? {}) as NoteDetail }));
  // the failed items of the scene's last two video checks: a step that failed twice is too hard as written
  const checks = db
    .select()
    .from(directorSteps)
    .where(and(eq(directorSteps.runId, ctx.runId), eq(directorSteps.step, "videocheck"), eq(directorSteps.item, unitId), eq(directorSteps.status, "success")))
    .orderBy(desc(directorSteps.finishedAt))
    .limit(2)
    .all();
  const failed = checks.map((c, k) => ({
    take: k === 0 ? "The latest take" : "The take before it",
    items: ((JSON.parse(c.output ?? "null") as CheckResult | null)?.items ?? [])
      .filter((x) => !x.ok)
      .map((x) => clipWords(`${x.item}${x.note ? ` (${x.note})` : ""}`, 40))
      .slice(0, 8),
  }));
  const input: P.SceneFixInput = {
    sceneId: unitId,
    logline: script.logline,
    characters: script.characters.map((c) => ({ id: c.id, name: c.name, role: c.role })),
    shots: shots.map((sh) => ({ id: sh.id, screenSec: sh.screenSec, framing: sh.camera.framing, people: sh.characterIds.map(name), startState: sh.startState, endState: sh.endState, steps: sh.actionSteps })),
    before: before ? { id: before.id, endState: before.endState } : undefined,
    after: after ? { id: after.id, startState: after.startState } : undefined,
    notes: notes.map((n) => ({ text: n.text, where: P.noteWhere(n.detail) })),
    failed,
    ask: ask.slice(0, 1000),
  };
  return { input, notes, shots };
}

/** Saves (or clears) a scene's "Fix scene" proposal in the run's config, read fresh so nothing else is lost. */
function saveFix(runId: string, unitId: string, fix: SceneFix | null) {
  const db = getDb();
  const run = db.select().from(directorRuns).where(eq(directorRuns.id, runId)).get()!;
  const cfg = JSON.parse(run.config) as DirectorConfig;
  const fixes = { ...(cfg.sceneFixes ?? {}) };
  if (fix) fixes[unitId] = fix;
  else delete fixes[unitId];
  db.update(directorRuns).set({ config: JSON.stringify({ ...cfg, sceneFixes: fixes }) }).where(eq(directorRuns.id, runId)).run();
  emit(runId);
}

const countSteps = (runId: string, name: string, item: string) =>
  getDb().select().from(directorSteps).where(and(eq(directorSteps.runId, runId), eq(directorSteps.step, name), eq(directorSteps.item, item))).all().length;

/**
 * Step 9, "Fix scene": one short call reads the scene's script with its open notes and the failed checks of its
 * last two takes. It finds the steps to change: a note against the script (one option), or a step the video model
 * cannot do (three options). The proposal waits in DirectorConfig.sceneFixes for the reviewer's choices; the script
 * is not touched, and no image or video is made.
 */
export function reviewScene(runId: string, unitId: string, ask: string): void {
  launch(runId, async (ctx) => {
    setPhase(ctx.runId, "review");
    const script = applyScriptEdits(await doScript(ctx), ctx.cfg.scriptEdits);
    const { input, notes, shots } = fixInput(ctx, script, unitId, ask);
    const prompt = P.sceneReviewPrompt(input);
    const n = countSteps(ctx.runId, "scenereview", unitId) + 1;
    const mockCtx = { scene: { shots: shots.map((sh) => ({ id: sh.id, steps: sh.actionSteps, characterIds: sh.characterIds })), notes: notes.length } };
    const r = await step(ctx, { key: `scenereview:${unitId}:${n}`, step: "scenereview", item: unitId, attempt: n, vendor: ctx.cfg.vendors.script, model: ctx.cfg.models.script, prompt, estUsd: textEst(ctx, 5000, 2500) }, (id) =>
      structured(ctx, id, "director_scenereview", prompt, sceneReviewWireSchema, [], mockCtx),
    );
    saveFix(ctx.runId, unitId, normalizeReview(r.output, shots.map((sh) => ({ id: sh.id, steps: sh.actionSteps })), notes.map((x) => x.id)));
  });
}

/**
 * Step 9, "Fix scene", one issue: judges the reviewer's own version of a step (doable: it becomes their choice;
 * too hard: three simpler versions of it replace the options), or makes three new options. One short call.
 */
export function beatOptions(runId: string, unitId: string, issueId: string, mine: string): void {
  const fix = (JSON.parse(getDb().select().from(directorRuns).where(eq(directorRuns.id, runId)).get()?.config ?? "{}") as DirectorConfig).sceneFixes?.[unitId];
  const issue = fix?.issues.find((i) => i.id === issueId);
  if (!fix || !issue) throw new Error("This choice is gone; run Fix scene again");
  launch(runId, async (ctx) => {
    setPhase(ctx.runId, "review");
    saveFix(ctx.runId, unitId, { ...fix, pending: issueId });
    try {
      const script = applyScriptEdits(await doScript(ctx), ctx.cfg.scriptEdits);
      const { input, shots } = fixInput(ctx, script, unitId, "");
      const prompt = P.beatOptionsPrompt({ ...input, shotId: issue.shotId, step: issue.step, why: issue.why, mine, seen: [...issue.seen, ...issue.options.map((o) => o.map((s) => `${s.sec} | ${s.what}`).join(" / "))] });
      const n = countSteps(ctx.runId, "beatoptions", unitId) + 1;
      const sh = shots.find((x) => x.id === issue.shotId);
      const mockCtx = { scene: { shots: sh ? [{ id: sh.id, steps: sh.actionSteps, characterIds: sh.characterIds }] : [], notes: 0 }, step: issue.step, mine };
      const r = await step(ctx, { key: `beatoptions:${unitId}:${n}`, step: "beatoptions", item: unitId, attempt: n, vendor: ctx.cfg.vendors.script, model: ctx.cfg.models.script, prompt, estUsd: textEst(ctx, 3000, 1000) }, (id) =>
        structured(ctx, id, "director_beatoptions", prompt, beatOptionsWireSchema, [], mockCtx),
      );
      const latest = (JSON.parse(getDb().select().from(directorRuns).where(eq(directorRuns.id, ctx.runId)).get()!.config) as DirectorConfig).sceneFixes?.[unitId] ?? fix;
      saveFix(ctx.runId, unitId, { ...latest, pending: undefined, issues: latest.issues.map((i) => (i.id === issueId ? withOptions(i, r.output, mine) : i)) });
    } catch (e) {
      saveFix(ctx.runId, unitId, { ...fix, pending: undefined });
      throw e;
    }
  });
}

/** Joins the current clips again (free: ffmpeg only), e.g. after a stitching fix. */
export function restitchDirector(runId: string): void {
  launch(runId, async (ctx) => {
    const { script } = await prepare(ctx);
    setPhase(ctx.runId, "stitch");
    await doStitch(ctx, script, nextStitchVersion(ctx.runId));
  });
}

/** Restarts runs a server restart interrupted (their finished steps are kept). */
export function resumeDirectorRuns(): string[] {
  const rows = getDb().select({ id: directorRuns.id }).from(directorRuns).where(eq(directorRuns.status, "running")).all();
  const out: string[] = [];
  for (const r of rows) {
    if (state.handles.has(r.id)) continue;
    getDb().update(directorSteps).set({ status: "cancelled", error: "interrupted by a server restart" }).where(and(eq(directorSteps.runId, r.id), eq(directorSteps.status, "running"))).run();
    startDirector(r.id);
    out.push(r.id);
  }
  return out;
}

export const modelIds = (v: DirectorConfig["vendors"]) => ({ script: MODELS[v.script].text?.id ?? "", image: MODELS[v.image].image?.id ?? "", video: MODELS[v.video].video?.id ?? "" });
