import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import pLimit from "p-limit";
import { and, desc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { artifacts, directorNotes, directorRuns, directorSteps } from "@/lib/db/schema";
import { MODELS } from "@/config/models";
import { getAdapter, isVendorMock } from "@/lib/providers";
import { CancelledError, RefusalError, type VideoImage } from "@/lib/providers/types";
import { MIME_BY_EXT, mediaPath, saveMedia } from "@/lib/media";
import { appendEndCard } from "@/lib/endcard";
import { BudgetGuard } from "@/lib/pipeline/budget";
import { monthlyRealSpend } from "@/lib/pipeline/repo";
import { bus, ensureRecorder } from "@/lib/pipeline/runner";
import { getSettings } from "@/lib/settings";
import type { AssetImage, Brief } from "@/lib/pipeline/types";
import type { z } from "zod";
import {
  breakdownSchema,
  characterSheetSchema,
  checkSchema,
  directorPlanWireSchema,
  directorScriptSchema,
  directorShotsWireSchema,
  editSchema,
  scenePromptSchema,
  pickSchema,
  type EditDecision,
  type Breakdown,
  type CheckResult,
  type DirectorPlanWire,
  type DirectorScript,
  type DirectorShotsWire,
  type ScriptShot,
} from "./schemas";
import * as P from "./prompts";
import {
  characterChecklist,
  keyframeChecklist,
  locationChecklist,
  normalizeScript,
  productChecklist,
  propChecklist,
  shotSpec,
  editInOf,
  screenOf,
  firstShotId,
  unitsOf,
  videoChecklist,
  type Scene,
  adBudget,
  fitLengths,
  enforceTiming,
  timingIssues,
  coverageIssues,
  scriptToWire,
} from "./script";
import { assemblePrompt } from "./assemble";
import { clipFrames, stitchWithCuts } from "./stitch";
import type { DirectorConfig, DirectorPhase, RefKind } from "./types";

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
  const real = [cfg.vendors.script, cfg.vendors.image, cfg.vendors.video].some((v) => !isVendorMock(v));
  const guard = new BudgetGuard(
    { runCapUsd: cfg.runCapUsd, real, monthlyBudgetUsd: getSettings().monthlyBudgetUsd, monthlySpentUsd: Math.max(0, monthlyRealSpend() - (real ? run.spendUsd : 0)) },
    run.spendUsd,
  );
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
    db.update(directorSteps)
      .set({ status, error: String((e as Error)?.message ?? e).slice(0, 2000), latencyMs: Date.now() - t0, finishedAt: Date.now() })
      .where(eq(directorSteps.id, id))
      .run();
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

async function structured<T>(ctx: Ctx, stepId: string, schemaName: string, prompt: string, schema: z.ZodType<T>, images: VideoImage[], mockCtx: object) {
  const a = getAdapter(ctx.cfg.vendors.script);
  const r = await a.generateStructured({ system: P.DIRECTOR_SYSTEM, prompt, schemaName, images, signal: ctx.signal, ctx: { runId: ctx.runId, nodeId: stepId }, meta: { director: mockCtx } }, schema);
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
  /** "upload" = the client's own photo, used as a hard reference with no check */
  source: "generated" | "upload";
  attempt: number;
  attempts: number;
  passed: boolean;
  flagged: boolean;
  reason: string;
}

interface CheckedSpec {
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
  if (c1?.pass) choice = { ...a1, attempt: 1, attempts: 1, passed: true, flagged: false, reason: "passed every check" };
  else if (c1 && ctx.cfg.maxRegenerations < 1) choice = { ...a1, attempt: 1, attempts: 1, passed: false, flagged: true, reason: "failed the check; regeneration is off" };
  else if (c1) {
    let a2: Img | null = null;
    try {
      a2 = (await gen(2, s.prompt + P.fixLine(c1.fix || c1.items.filter((x) => !x.ok).map((x) => `${x.item}: ${x.note}`).join("\n")))).output;
    } catch (e) {
      if (e instanceof CancelledError || e instanceof BudgetAbort) throw e;
    }
    if (!a2) choice = { ...a1, attempt: 1, attempts: 2, passed: false, flagged: true, reason: "failed the check; the regeneration failed" };
    else {
      const c2 = await runCheck(ctx, s, a2, 2).catch((e) => {
        if (e instanceof CancelledError || e instanceof BudgetAbort) throw e;
        return null;
      });
      if (c2?.pass) choice = { ...a2, attempt: 2, attempts: 2, passed: true, flagged: false, reason: "the regeneration passed every check" };
      else {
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
        choice = { ...chosen, attempt: b ? 2 : 1, attempts: 2, passed: false, flagged: true, reason: pick ? `both attempts failed a check; picked ${b ? "B (attempt 2)" : "A (attempt 1)"}: ${pick.output.reason}` : "both attempts failed a check; kept attempt 1" };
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
  const final = enforceTiming(script, ctx.cfg.shotSec, budget);
  const r = await step(ctx, { key: "script", step: "scriptfinal", item: null }, async () => ({ output: { ...final, timing: { draftIssues: issues, afterRevision: remaining, enforced: timingIssues(script, budget).length > 0 }, warnings } }));
  return r.output;
}

// ------------------------------------------------------------------ step 2 + 3: references and check A

export interface RefSet {
  characters: Record<string, Choice>;
  locations: Record<string, Choice>;
  props: Record<string, Choice>;
  product: Choice;
  sheets: Record<string, { sheet: string; keyFeatures: string[] }>;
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
  const locs = usedLocs.map((l) =>
    limit(async () => {
      const i = s.locations.findIndex((x) => x.id === l.id);
      const prefix = `ref:location:${l.id}`;
      const choice = up.locations[i]
        ? await uploadChoice(ctx, `${prefix}:choice`, "location", l.id, up.locations[i])
        : await generateChecked(ctx, { prefix, kind: "reference", refKind: "location", item: l.id, what: `the location plate of ${l.name}`, spec: `${l.name}. ${l.description}. ${l.timeOfDay}.`, items: locationChecklist(s, l.id, style), prompt: P.locationRefPrompt(l, style), refs: [] });
      return [l.id, choice] as const;
    }),
  );
  const props = heroProps.map((p) =>
    limit(async () => {
      // a prop often holds the product (a crate of it, the last pack on a shelf): make and check it against the product reference
      const productRef = readImage(await product, `the product: ${s.product.name}`);
      const choice = await generateChecked(ctx, { prefix: `ref:prop:${p.id}`, kind: "reference", refKind: "prop", item: p.id, what: `the prop reference of ${p.name}`, spec: `${p.name}. ${p.description}.`, items: propChecklist(s, p.id, style), prompt: P.propRefPrompt(p, s, style), refs: [productRef], compare: [productRef] });
      return [p.id, choice] as const;
    }),
  );
  // wait for EVERY reference job before failing, so no paid call is still running when the run stops
  await Promise.allSettled([...chars, product, ...locs, ...props]);
  const [c, pr, l, pp] = await Promise.all([settle(chars), product, settle(locs), settle(props)]);
  return {
    characters: Object.fromEntries(c.map(([id, ch]) => [id, ch])),
    sheets: Object.fromEntries(c.map(([id, , sh]) => [id, sh])),
    product: pr,
    locations: Object.fromEntries(l),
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

// ------------------------------------------------------------------ step 4: shot breakdown

async function doBreakdown(ctx: Ctx, s: DirectorScript, refs: RefSet): Promise<Breakdown> {
  const sheets = Object.fromEntries(Object.entries(refs.sheets).map(([id, x]) => [id, x.sheet]));
  const prompt = P.breakdownPrompt(s, sheets, ctx.cfg.vendors.video, ctx.cfg.models.video, ctx.cfg.style);
  const r = await step(ctx, { key: "breakdown", step: "breakdown", vendor: ctx.cfg.vendors.script, model: ctx.cfg.models.script, prompt, estUsd: textEst(ctx, 6000, 4000) }, (id) =>
    structured(ctx, id, "director_breakdown", prompt, breakdownSchema, [], { shotIds: s.shots.map((x) => x.id) }),
  );
  return r.output;
}

const shotPlan = (bd: Breakdown, shot: ScriptShot, i: number) =>
  bd.shots.find((x) => x.shotId === shot.id) ?? bd.shots[i] ?? { shotId: shot.id, keyframePrompt: shot.startState, videoPrompt: shot.action, continuityIn: "", continuityOut: "" };

// ------------------------------------------------------------------ step 5 + 6: keyframes and check B

function shotRefs(s: DirectorScript, shot: ScriptShot, refs: RefSet): VideoImage[] {
  const out: VideoImage[] = [];
  const loc = refs.locations[shot.locationId];
  const l = s.locations.find((x) => x.id === shot.locationId);
  if (loc) out.push(readImage(loc, `the location: ${l?.name ?? shot.locationId}`));
  for (const id of shot.characterIds) {
    const c = s.characters.find((x) => x.id === id);
    if (refs.characters[id]) out.push(readImage(refs.characters[id], `the person: ${c?.name ?? id}`));
  }
  if (shot.productVisible) out.push(readImage(refs.product, `the product: ${s.product.name}`));
  for (const pid of shot.propIds) {
    const p = s.props.find((x) => x.id === pid);
    if (refs.props[pid]) out.push(readImage(refs.props[pid], `the prop: ${p?.name ?? pid}`));
  }
  return out;
}

function keyframeSpec(ctx: Ctx, s: DirectorScript, bd: Breakdown, refSet: RefSet, shot: ScriptShot, i: number, prefix: string, extra = ""): CheckedSpec {
  const plan = shotPlan(bd, shot, i);
  const refs = shotRefs(s, shot, refSet);
  return {
    prefix,
    kind: "keyframe",
    item: shot.id,
    what: `the first frame (keyframe) of shot ${shot.id}`,
    spec: shotSpec(s, shot),
    items: keyframeChecklist(s, shot, ctx.cfg.style),
    prompt: P.keyframePrompt(plan.keyframePrompt, shot, plan.continuityIn, ctx.cfg.style, s.locations.find((l) => l.id === shot.locationId)) + extra,
    refs,
    compare: refs,
  };
}

async function doKeyframes(ctx: Ctx, s: DirectorScript, bd: Breakdown, refs: RefSet): Promise<Record<string, Choice>> {
  const limit = pLimit(3);
  // every camera set-up gets a checked keyframe: a scene's first one is the take's first frame, the others are its storyboard
  const res = await settle(s.shots.map((shot, i) => ({ shot, i })).map(({ shot, i }) => limit(async () => [shot.id, await generateChecked(ctx, keyframeSpec(ctx, s, bd, refs, shot, i, `keyframe:${shot.id}`))] as const)));
  return Object.fromEntries(res);
}

// ------------------------------------------------------------------ step 7: video

interface VideoInputs {
  label: string;
  firstFrame?: VideoImage;
  references: VideoImage[];
  /** true when no image of a person is sent, so the prompt must carry each person's look in words */
  needsIdentityText: boolean;
}

/**
 * Inputs to try for one clip, best first. A step only runs when the vendor refused an input image
 * (Seedance refuses realistic faces): keyframe -> people + product references -> images without people -> text only.
 */
export function videoLadder(keyframe: VideoImage | null, people: VideoImage[], things: VideoImage[], boards: VideoImage[] = []): VideoInputs[] {
  // storyboard frames (the scene's other set-ups) show people, so they go with the rungs that may show people
  const withPeople = [...boards, ...people, ...things].slice(0, 8);
  const list: VideoInputs[] = keyframe ? [{ label: boards.length ? "keyframe as first frame + storyboard" : "keyframe as first frame", firstFrame: keyframe, references: withPeople, needsIdentityText: false }] : [];
  if (people.length || boards.length) list.push({ label: "people + product references", references: withPeople, needsIdentityText: false });
  if (things.length) list.push({ label: "references without people", references: things, needsIdentityText: true });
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
}

/** keyframe null: the clip is made from the references only (used when the keyframe itself is wrong). */
async function makeClip(ctx: Ctx, s: DirectorScript, refs: RefSet, shot: ScriptShot, basePrompt: string, keyframe: Choice | null, prefix: string, boards: VideoImage[] = []): Promise<ClipOutput> {
  const people = shot.characterIds.filter((id) => refs.characters[id]).map((id) => readImage(refs.characters[id], `the person: ${s.characters.find((c) => c.id === id)?.name ?? id}`));
  const things: VideoImage[] = [];
  if (shot.productVisible) things.push(readImage(refs.product, `the product: ${s.product.name}`));
  const loc = refs.locations[shot.locationId];
  if (loc) things.push(readImage(loc, "the location"));
  const ladder = videoLadder(keyframe ? readImage(keyframe, `first frame of ${shot.id}`) : null, people, things, boards);
  const identity = shot.characterIds
    .map((id) => {
      const c = s.characters.find((x) => x.id === id);
      const sh = refs.sheets[id];
      return c ? `- ${c.name}: ${sh ? sh.keyFeatures.join(", ") : `${c.appearance}; ${c.wardrobe}`}` : "";
    })
    .filter(Boolean)
    .join("\n");
  const refused: string[] = [];
  const a = getAdapter(ctx.cfg.vendors.video);
  for (let k = 0; k < ladder.length; k++) {
    const inp = ladder[k];
    // the assembled prompt of a Seedance take already has an ACTIVE REFERENCES block with each person's look
    const prompt = inp.needsIdentityText && identity && !/^ACTIVE REFERENCES$/m.test(basePrompt) ? `${basePrompt}\nPeople in this shot (draw them exactly like this):\n${identity}` : basePrompt;
    try {
      const r = await step(ctx, { key: `${prefix}:${k + 1}`, step: "video", item: shot.id, attempt: k + 1, vendor: ctx.cfg.vendors.video, model: ctx.cfg.models.video, prompt, estUsd: a.estimateCost("video", { seconds: shot.durationSec }) }, async (id) => {
        const res = await a.generateVideo({ prompt, aspectRatio: ctx.brief.aspectRatio, durationSec: shot.durationSec, firstFrame: inp.firstFrame, references: inp.references, signal: ctx.signal, ctx: { runId: ctx.runId, nodeId: id } });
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

/** People, product and place references of a clip, for the video check. */
function clipRefs(s: DirectorScript, refs: RefSet, u: ScriptShot): VideoImage[] {
  const out: VideoImage[] = [];
  for (const id of u.characterIds) if (refs.characters[id]) out.push(readImage(refs.characters[id], `the person: ${s.characters.find((c) => c.id === id)?.name ?? id}`));
  if (u.productVisible) out.push(readImage(refs.product, `the product: ${s.product.name}`));
  if (refs.locations[u.locationId]) out.push(readImage(refs.locations[u.locationId], "the location"));
  return out.slice(0, 6);
}

/** Step 7b: the script model checks frames sampled through the clip against the references. null = could not check. */
async function videoCheck(ctx: Ctx, s: DirectorScript, refs: RefSet, u: ScriptShot, clip: ClipOutput, attempt: number, prefix: string) {
  const frames = (await clipFrames(clip.path, 2)).slice(0, 30);
  if (!frames.length) return null;
  const items = videoChecklist(s, u, ctx.cfg.style);
  const compare = clipRefs(s, refs, u);
  const prompt = P.videoCheckPrompt(`the clip of ${u.id}`, items, frames.map((f) => f.t), compare.map((c) => c.label ?? "reference"));
  const r = await step(ctx, { key: `${prefix}:check:${attempt}`, step: "videocheck", item: u.id, attempt, vendor: ctx.cfg.vendors.script, model: ctx.cfg.models.script, prompt, estUsd: textEst(ctx, 6000, 900) }, (id) =>
    structured(ctx, id, "director_check", prompt, checkSchema, [...frames.map((f) => ({ bytes: f.bytes, mime: "image/jpeg", label: `t=${f.t.toFixed(1)}s` })), ...compare], { items, attempt }),
  );
  const out = items.map((item, i) => r.output.items[i] ?? { item, ok: false, note: "not answered" });
  return { items: out, fix: r.output.fix, pass: out.every((x) => x.ok) };
}

function nonFatal(e: unknown): null {
  if (e instanceof CancelledError || e instanceof BudgetAbort) throw e;
  return null;
}

/**
 * One clip with the user's check rule: make it, check its frames against the references; on a fail make
 * it once more with the fix and keep the better of the two (flagged if neither passed).
 */
async function checkedClip(ctx: Ctx, s: DirectorScript, refs: RefSet, u: ScriptShot, prompt: string, keyframe: Choice | null, prefix: string, boards: VideoImage[] = []): Promise<ClipOutput> {
  const choiceKey = `${prefix}:clipchoice`;
  const done = stepOutput<ClipOutput>(ctx.runId, choiceKey);
  if (done) return done.output;
  const c1 = await makeClip(ctx, s, refs, u, prompt, keyframe, `${prefix}:a1`, boards);
  const k1 = await videoCheck(ctx, s, refs, u, c1, 1, prefix).catch(nonFatal);
  let chosen: ClipOutput = c1;
  let check = k1;
  let reason = !k1 ? "not checked (no frames or the check failed)" : k1.pass ? "passed the video check" : "failed the video check";
  if (k1 && !k1.pass && ctx.cfg.maxRegenerations >= 1) {
    const fix = k1.fix || k1.items.filter((x) => !x.ok).map((x) => `${x.item}: ${x.note}`).join("\n");
    const c2 = await makeClip(ctx, s, refs, u, prompt + P.fixLine(fix), keyframe, `${prefix}:a2`, boards).catch(nonFatal);
    const k2 = c2 ? await videoCheck(ctx, s, refs, u, c2, 2, prefix).catch(nonFatal) : null;
    const score = (k: typeof k1 | null) => (k ? k.items.filter((x) => x.ok).length : -1);
    if (c2 && (k2?.pass || score(k2) > score(k1))) {
      chosen = c2;
      check = k2;
      reason = k2?.pass ? "the regeneration passed the video check" : "both takes failed the video check; kept the regeneration (more items right)";
    } else reason = c2 ? "both takes failed the video check; kept the first (more items right)" : "failed the video check; the regeneration failed";
  }
  const out: ClipOutput = { ...chosen, passed: !!check?.pass, flagged: !!check && !check.pass, reason, checkItems: check?.items ?? [] };
  await step(ctx, { key: choiceKey, step: "clipchoice", item: u.id }, async () => ({ output: out }));
  return out;
}

/** The timed beats of one take (scene mode), written by the script model from the scene's shots. Code adds everything else. */
async function scenePromptFor(ctx: Ctx, s: DirectorScript, sc: Scene): Promise<string> {
  const shots = sc.shotIds.map((id) => s.shots.find((x) => x.id === id)!).filter(Boolean);
  const prompt = P.scenePrompt(sc, shots, s, ctx.cfg.vendors.video, ctx.cfg.models.video, ctx.cfg.style);
  const r = await step(ctx, { key: `sceneprompt:${sc.id}`, step: "breakdown", item: sc.id, vendor: ctx.cfg.vendors.script, model: ctx.cfg.models.script, prompt, estUsd: textEst(ctx, 3000, 800) }, (id) =>
    structured(ctx, id, "director_sceneprompt", prompt, scenePromptSchema, [], { shotIds: sc.shotIds }),
  );
  // runs made before the beats-only prompt stored { videoPrompt } under the same step key
  const out = r.output as { beats?: string; videoPrompt?: string };
  return out.beats ?? out.videoPrompt ?? "";
}

/** The keyframes of a scene's other set-ups, as storyboard references for its take (none for single shots). */
function storyboard(s: DirectorScript, u: ScriptShot, kf: (shotId: string) => Choice | undefined): VideoImage[] {
  const ids = (u as Scene).shotIds?.slice(1) ?? [];
  return ids
    .map((id) => {
      const k = kf(id);
      const sh = s.shots.find((x) => x.id === id);
      return k ? readImage(k, `storyboard: the set-up of ${id} (${sh?.camera.framing ?? ""}; ${sh?.blocking ?? ""})`) : null;
    })
    .filter((x): x is VideoImage => !!x)
    .slice(0, 4);
}

/**
 * The prompt sent to the video model for one unit (shot or scene): the script model writes only the timed beats,
 * and assemblePrompt() copies the plan's fixed facts around them word for word. The footer (sound, real-time
 * speed, no dialogue) and the fix and note lines are added after.
 */
async function unitPrompt(ctx: Ctx, s: DirectorScript, bd: Breakdown, refs: RefSet, u: ScriptShot): Promise<string> {
  const sheets = refs.sheets;
  const useCraftText = ctx.cfg.useCraftText !== false;
  const vendor = ctx.cfg.vendors.video;
  if ((u as Scene).shotIds) {
    const shots = (u as Scene).shotIds.map((id) => s.shots.find((x) => x.id === id)!).filter(Boolean);
    const beats = await scenePromptFor(ctx, s, u as Scene);
    return P.videoPrompt(assemblePrompt(vendor, { script: s, shots, durationSec: u.durationSec, beats, sheets, useCraftText }), u, "");
  }
  const i = s.shots.findIndex((x) => x.id === u.id);
  const plan = shotPlan(bd, u, i);
  return P.videoPrompt(assemblePrompt(vendor, { script: s, shots: [u], durationSec: u.durationSec, beats: plan.videoPrompt, sheets, useCraftText }), u, plan.continuityOut);
}

async function doVideos(ctx: Ctx, s: DirectorScript, bd: Breakdown, refs: RefSet, keyframes: Record<string, Choice>) {
  const limit = pLimit(2);
  await settle(
    unitsOf(s, ctx.cfg).map((u) =>
      limit(async () => {
        if (currentClip(ctx.runId, u.id)) return; // already made (resume, or a run made before video checks)
        return checkedClip(ctx, s, refs, u, await unitPrompt(ctx, s, bd, refs, u), keyframes[firstShotId(u)] ?? null, `video:${u.id}`, storyboard(s, u, (id) => keyframes[id]));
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
    let endCard = "off";
    const ec = ctx.brief.endCard;
    if (ec?.enabled) {
      const text = ec.text?.trim() || s.tagline;
      try {
        finalPath = await appendEndCard(st.name, { logoPath: ec.logo?.path ?? null, text, background: ec.background });
        endCard = "added";
      } catch (e) {
        endCard = `skipped: ${(e as Error).message}`;
      }
    }
    addArtifact(id, "video_final", null, finalPath, "video/mp4", { transitions: st.transitions, endCard });
    return { output: { path: finalPath, transitions: st.transitions, seconds: st.seconds, endCard, clips: used } as StitchOutput };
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
  const script = await doScript(ctx);
  setPhase(ctx.runId, "references");
  const refs = await doReferences(ctx, script);
  setPhase(ctx.runId, "breakdown");
  const bd = await doBreakdown(ctx, script, refs);
  return { script, refs, bd };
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
    const { script, refs, bd } = await prepare(ctx);
    setPhase(ctx.runId, "keyframes");
    const keyframes = await doKeyframes(ctx, script, bd, refs);
    setPhase(ctx.runId, "video");
    await doVideos(ctx, script, bd, refs, keyframes);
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
  const db = getDb();
  const note = db.select().from(directorNotes).where(eq(directorNotes.id, noteId)).get();
  if (!note || note.runId !== runId) throw new Error("Note not found");
  launch(runId, async (ctx) => {
    db.update(directorNotes).set({ status: "rerolling", rerollKey: `reroll:${noteId}` }).where(eq(directorNotes.id, noteId)).run();
    try {
      const { script, refs, bd } = await prepare(ctx);
      setPhase(ctx.runId, "review");
      const unit = unitsOf(script, ctx.cfg).find((x) => x.id === note.shotId);
      if (!unit) throw new Error(`${note.shotId} is not a shot or scene of this run`);
      const opener = firstShotId(unit);
      const i = script.shots.findIndex((x) => x.id === opener);
      const shot = script.shots[i];
      const extra = P.noteLine(note.text);
      let keyframe: Choice | null | undefined = mode === "video-no-keyframe" ? null : currentKeyframe(ctx.runId, opener);
      if (mode === "keyframe" || keyframe === undefined) keyframe = await generateChecked(ctx, keyframeSpec(ctx, script, bd, refs, shot, i, `reroll:${noteId}:keyframe:${opener}`, extra));
      await checkedClip(ctx, script, refs, unit, (await unitPrompt(ctx, script, bd, refs, unit)) + extra, keyframe, `reroll:${noteId}:video:${unit.id}`, storyboard(script, unit, (id) => currentKeyframe(ctx.runId, id)));
      await doStitch(ctx, script, nextStitchVersion(ctx.runId));
      db.update(directorNotes).set({ status: "rerolled" }).where(eq(directorNotes.id, noteId)).run();
    } catch (e) {
      db.update(directorNotes).set({ status: "failed" }).where(eq(directorNotes.id, noteId)).run();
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
