import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { and, eq } from "drizzle-orm";
import pLimit from "p-limit";
import { getDb } from "@/lib/db/client";
import { apiCalls, artifacts, runs as runsTable, stageNodes } from "@/lib/db/schema";
import { CAPABILITY_MATRIX, type StageId } from "@/config/capabilities";
import { MODELS, type Vendor } from "@/config/models";
import { getAdapter, isVendorMock } from "@/lib/providers";
import { setCallRecorder, SchemaError } from "@/lib/providers/base";
import { CancelledError, RefusalError, type VideoImage } from "@/lib/providers/types";
import { getSettings } from "@/lib/settings";
import { mediaPath, saveMedia, stitchClips } from "@/lib/media";
import { appendEndCard } from "@/lib/endcard";
import { BudgetGuard } from "./budget";
import { briefVars, compileStagePrompts, sha } from "./compiler";
import { castOf, shotCast } from "./cast";
import { locationOfShot, locationsOf } from "./locations";
import { goldenUpstream } from "./golden";
import { assetUseFor, REPLACED_PROMPT, referenceNote, type AssetUse } from "./assets";
import { getVersionContent } from "./prompts";
import { getNode, getRun, monthlyRealSpend, nodeArtifacts, nodeSummary, rootNode, runNodes, staleSet, updateNode, updateRun } from "./repo";
import { STAGES } from "./stages";
import { TERMINAL_BAD, TERMINAL_OK, type Brief, type NodeStatus, type StyleSettings, type UpstreamOutputs } from "./types";

interface Handle {
  controller: AbortController;
  limiters: Map<string, ReturnType<typeof pLimit>>;
  guard: BudgetGuard;
  started: Set<string>;
  tick: () => void;
  cancelled: boolean;
  golden?: UpstreamOutputs;
  finished: Promise<void>;
}

const G = globalThis as unknown as { __adpipe?: { handles: Map<string, Handle>; bus: EventEmitter; recorderSet: boolean } };
const state = (G.__adpipe ??= { handles: new Map(), bus: new EventEmitter(), recorderSet: false });
state.bus.setMaxListeners(100);
export const bus = state.bus;

export function emitRun(runId: string) {
  bus.emit(`run:${runId}`);
}
export function isRunActive(runId: string): boolean {
  return state.handles.has(runId);
}

export function ensureRecorder() {
  if (state.recorderSet) return;
  state.recorderSet = true;
  setCallRecorder((r) => {
    getDb()
      .insert(apiCalls)
      .values({
        id: randomUUID(),
        runId: r.ctx?.runId ?? null,
        nodeId: r.ctx?.nodeId ?? null,
        vendor: r.vendor,
        model: r.model,
        op: r.op,
        request: r.request,
        response: r.response ?? null,
        tokensIn: r.tokensIn ?? null,
        tokensOut: r.tokensOut ?? null,
        costUsd: r.costUsd,
        latencyMs: r.latencyMs,
        error: r.error ?? null,
        mock: r.mock ? 1 : 0,
        createdAt: Date.now(),
      })
      .run();
  });
}

const parse = <T>(s: string | null | undefined, fallback: T): T => {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};

// ------------------------------------------------------------------ public API

export function startRun(runId: string): void {
  ensureRecorder();
  if (state.handles.has(runId)) return;
  const run = getRun(runId);
  if (!run) throw new Error(`Run ${runId} not found`);
  const settings = getSettings();
  const config = parse<any>(run.config, {});
  const nodes = runNodes(runId);
  const real = nodes.some((n) => !isVendorMock(n.vendor as Vendor));
  const guard = new BudgetGuard(
    { runCapUsd: Number(config.runCapUsd) > 0 ? Number(config.runCapUsd) : Infinity, monthlySpentUsd: monthlyRealSpend(), monthlyBudgetUsd: settings.monthlyBudgetUsd, real },
    run.spendUsd,
  );
  const handle: Handle = {
    controller: new AbortController(),
    limiters: new Map(),
    guard,
    started: new Set(),
    tick: () => {},
    cancelled: false,
    finished: Promise.resolve(),
  };
  if (config.golden) handle.golden = goldenUpstream(parse<Brief>(run.briefSnapshot, {} as Brief));
  state.handles.set(runId, handle);
  updateRun(runId, { status: "running", finishedAt: null });
  emitRun(runId);
  handle.finished = drive(runId, handle)
    .catch((e) => console.error("[runner] drive crashed", e))
    .finally(() => finishRun(runId, handle));
}

export function cancelRun(runId: string): void {
  const h = state.handles.get(runId);
  if (h) {
    h.cancelled = true;
    h.controller.abort();
    h.tick();
    return;
  }
  // not running in this process (e.g. stale after restart): mark in DB
  for (const n of runNodes(runId)) if (n.status === "pending" || n.status === "running") updateNode(n.id, { status: "cancelled" });
  updateRun(runId, { status: "cancelled", finishedAt: Date.now() });
  emitRun(runId);
}

/** Re-run a failed/refused/cancelled node (and the nodes it blocked). */
export function retryNode(runId: string, nodeId: string): void {
  const nodes = runNodes(runId);
  const target = nodes.find((n) => n.id === nodeId);
  if (!target) throw new Error("Node not found");
  if (!["failed", "refused", "cancelled", "blocked"].includes(target.status)) throw new Error(`Node is ${target.status}; only failed, refused, cancelled or blocked nodes can be retried`);
  const reset = new Set<string>([nodeId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const n of nodes) {
      if (reset.has(n.id)) continue;
      if (parse<string[]>(n.deps, []).some((d) => reset.has(d)) && ["blocked", "cancelled", "pending"].includes(n.status)) {
        reset.add(n.id);
        grew = true;
      }
    }
  }
  // also revive other cancelled nodes in the run when the run itself was cancelled/aborted
  for (const n of nodes) if (reset.has(n.id)) updateNode(n.id, { status: "pending", error: null, retries: 0, finishedAt: null });
  const h = state.handles.get(runId);
  if (h) {
    for (const id of reset) h.started.delete(id);
    h.tick();
  } else {
    startRun(runId);
  }
  emitRun(runId);
}

/** On boot: restart runs that were interrupted mid-flight. */
export function resumeInterrupted(): string[] {
  ensureRecorder();
  const rows = getDb().select().from(runsTable).where(eq(runsTable.status, "running")).all();
  const resumed: string[] = [];
  for (const r of rows) {
    if (state.handles.has(r.id)) continue;
    for (const n of runNodes(r.id)) if (n.status === "running") updateNode(n.id, { status: "pending" });
    startRun(r.id);
    resumed.push(r.id);
  }
  return resumed;
}

// ------------------------------------------------------------------ scheduler

async function drive(runId: string, h: Handle): Promise<void> {
  const concurrency = getSettings().concurrency;
  const limiter = (vendor: string) => {
    let l = h.limiters.get(vendor);
    if (!l) h.limiters.set(vendor, (l = pLimit(concurrency)));
    return l;
  };

  await new Promise<void>((resolve) => {
    let inflight = 0;
    let done = false;
    const tick = () => {
      if (done) return;
      const nodes = runNodes(runId);
      const byId = new Map(nodes.map((n) => [n.id, n]));

      if (h.controller.signal.aborted || h.guard.aborted) {
        for (const n of nodes) if (n.status === "pending") updateNode(n.id, { status: "cancelled", error: h.guard.aborted ? h.guard.reason : "Run cancelled" });
        emitRun(runId);
        if (inflight === 0) {
          done = true;
          resolve();
        }
        return;
      }

      let changed = false;
      for (const n of nodes) {
        if (n.status !== "pending") continue;
        const deps = parse<string[]>(n.deps, []).map((d) => byId.get(d));
        if (deps.some((d) => d && TERMINAL_BAD.includes(d.status as NodeStatus))) {
          updateNode(n.id, { status: "blocked", error: "Blocked: an upstream stage did not succeed", finishedAt: Date.now() });
          changed = true;
        }
      }
      if (changed) emitRun(runId);

      let started = 0;
      const fresh = changed ? runNodes(runId) : nodes;
      const fresh2 = new Map(fresh.map((n) => [n.id, n]));
      for (const n of fresh) {
        if (n.status !== "pending" || h.started.has(n.id)) continue;
        const deps = parse<string[]>(n.deps, []).map((d) => fresh2.get(d));
        if (!deps.every((d) => !d || TERMINAL_OK.includes(d.status as NodeStatus))) continue;
        h.started.add(n.id);
        inflight++;
        started++;
        limiter(n.vendor)(() => execNode(runId, n.id, h))
          .catch((e) => console.error("[runner] node crashed", e))
          .finally(() => {
            inflight--;
            tick();
          });
      }

      const pending = fresh.filter((n) => n.status === "pending" && !h.started.has(n.id) || n.status === "pending");
      const running = fresh.some((n) => n.status === "running");
      if (inflight === 0 && started === 0 && !running) {
        // nothing runnable: any leftover pending nodes can never run
        for (const n of pending) updateNode(n.id, { status: "blocked", error: "Blocked: dependencies never completed" });
        done = true;
        resolve();
      }
    };
    h.tick = tick;
    tick();
  });
}

function finishRun(runId: string, h: Handle) {
  state.handles.delete(runId);
  const nodes = runNodes(runId);
  const spend = nodes.filter((n) => n.status !== "reused").reduce((a, n) => a + (n.costUsd ?? 0), 0);
  const status = h.guard.aborted ? "aborted_budget" : h.cancelled ? "cancelled" : "completed";
  updateRun(runId, { status, spendUsd: spend, finishedAt: Date.now() });
  if (h.guard.aborted) {
    const r = getRun(runId);
    const cfg = parse<any>(r?.config, {});
    updateRun(runId, { config: JSON.stringify({ ...cfg, abortReason: h.guard.reason }) });
  }
  emitRun(runId);
}

// ------------------------------------------------------------------ node execution

function resolveUpstream(runId: string, nodeDeps: string[], h: Handle): UpstreamOutputs {
  if (h.golden) return h.golden;
  const out: UpstreamOutputs = {};
  for (const id of nodeDeps) {
    const dep = getNode(id);
    if (!dep) continue;
    const root = rootNode(dep);
    (out as any)[dep.stage] = parse(root.output, null);
  }
  return out;
}

type Ref = { image: VideoImage; artifactId: string };

/**
 * Like Promise.all, but waits for every item before failing, so items already in flight finish,
 * get saved and get their cost booked (they are billed either way). Then rethrows the first error.
 */
async function settleAll<T>(items: Promise<T>[]): Promise<T[]> {
  const res = await Promise.allSettled(items);
  const bad = res.find((r): r is PromiseRejectedResult => r.status === "rejected");
  if (bad) throw bad.reason;
  return res.map((r) => (r as PromiseFulfilledResult<T>).value);
}

/** A vendor refused one of the input images (not the prompt text). */
const INPUT_IMAGE_REFUSAL = /InputImage|input image|real person|PrivacyInformation/i;

interface VideoInputs { label: string; firstFrame?: Ref; references: Ref[] }

/**
 * Inputs to try for one clip, best first. Each step drops images a vendor may refuse (photoreal people):
 * keyframe -> character sheets + product sheet as references -> product sheet only -> text only.
 */
export function videoInputAttempts(first: Ref | undefined, sheets: Ref[], product: Ref | undefined): VideoInputs[] {
  const list: VideoInputs[] = [];
  if (first) list.push({ label: "keyframe", firstFrame: first, references: sheets });
  if (sheets.some((x) => x !== product)) list.push({ label: "character and product references", references: sheets });
  if (product) list.push({ label: "product reference", references: [product] });
  list.push({ label: "text only", references: [] });
  return list;
}

/** The brief's uploaded image as a reference. Its id is "upload:<file>" so the artifact meta shows where it came from. */
function uploadRef(path: string, mime: string): Ref {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(mediaPath(path));
  } catch {
    throw new Error(`An uploaded image on the brief is missing from data/media (${path}). Re-upload it on the Briefs page.`);
  }
  return { image: { bytes, mime, label: "the client's photo" }, artifactId: `upload:${path}` };
}

/**
 * Every image produced by this node's upstream image nodes, by role: keyframes and shot settings by
 * shot, character sheets by cast id, location masters by location id, and the product sheet.
 */
function upstreamImages(nodeDeps: string[], upstream: UpstreamOutputs) {
  const keyframes = new Map<string, Ref>();
  const settings = new Map<string, Ref>();
  const sheets = new Map<string, Ref>();
  const masters = new Map<string, Ref>();
  let product: Ref | undefined;
  const cast = castOf(upstream.character);
  const locs = locationsOf(upstream.scene);
  for (const id of nodeDeps) {
    const dep = getNode(id);
    if (!dep || CAPABILITY_MATRIX[dep.stage as StageId]?.modality !== "image") continue;
    for (const a of nodeArtifacts(rootNode(dep).id)) {
      if (a.kind !== "image") continue;
      let bytes: Buffer;
      try {
        bytes = fs.readFileSync(mediaPath(a.path));
      } catch {
        continue; // missing file: generate without this reference
      }
      const img = (label?: string): Ref => ({ image: { bytes, mime: a.mime, label }, artifactId: a.id });
      switch (dep.stage) {
        case "characterImage": {
          // legacy runs stored one sheet without an id: it belongs to the main character
          const cid = a.shotId ?? cast[0]?.id ?? "c1";
          if (!sheets.has(cid)) sheets.set(cid, img(cast.find((c) => c.id === cid)?.name ?? "the main character"));
          break;
        }
        case "productImage":
          product ??= img(`the product (${(upstream as any).productName ?? "as advertised"})`);
          break;
        case "locationImage":
          if (a.shotId) masters.set(a.shotId, img(`the location: ${locs.find((l) => l.id === a.shotId)?.name ?? "wide view"}`));
          break;
        case "shotSetting":
          if (a.shotId) settings.set(a.shotId, img("the empty set for this shot, from this camera angle"));
          break;
        case "keyframes":
          if (a.shotId) keyframes.set(a.shotId, img());
          break;
      }
    }
  }
  return { keyframes, settings, sheets, masters, product };
}

/** Which reference images a request uses, by stage. Video allows at most 6 references. */
function referencesFor(stage: StageId, shotId: string | null, imgs: ReturnType<typeof upstreamImages>, upstream: UpstreamOutputs): Ref[] {
  if (!shotId) return [];
  const castRefs = () => shotCast(upstream.character, upstream.actions, shotId).map((c) => imgs.sheets.get(c.id)).filter((x): x is Ref => !!x);
  if (stage === "shotSetting") {
    const loc = locationOfShot(upstream.scene, shotId);
    const master = loc ? imgs.masters.get(loc.id) : undefined;
    return master ? [master] : [];
  }
  if (stage === "keyframes") return [imgs.settings.get(shotId), ...castRefs(), imgs.product].filter((x): x is Ref => !!x);
  if (stage === "video") return [...castRefs(), imgs.product].filter((x): x is Ref => !!x).slice(0, 6);
  return [];
}

function estimateNodeCost(stage: StageId, vendor: Vendor, prompts: { text: string; system: string }[], shotSecs: number[]): number {
  const adapter = getAdapter(vendor);
  const mod = CAPABILITY_MATRIX[stage].modality;
  if (mod === "text") {
    const tin = prompts.reduce((a, p) => a + Math.ceil((p.text.length + p.system.length) / 4), 0);
    return adapter.estimateCost("text", { tokensIn: tin, tokensOut: 800 });
  }
  if (mod === "image") return adapter.estimateCost("image", { images: prompts.length });
  return adapter.estimateCost("video", { seconds: shotSecs.reduce((a, b) => a + b, 0) });
}

async function execNode(runId: string, nodeId: string, h: Handle): Promise<void> {
  const node = getNode(nodeId)!;
  const run = getRun(runId)!;
  const stage = node.stage as StageId;
  const vendor = node.vendor as Vendor;
  const def = STAGES[stage];
  const signal = h.controller.signal;
  const t0 = Date.now();

  if (signal.aborted || h.guard.aborted) {
    updateNode(nodeId, { status: "cancelled", error: h.guard.aborted ? h.guard.reason : "Run cancelled", finishedAt: Date.now() });
    return;
  }
  updateNode(nodeId, { status: "running", startedAt: t0, error: null });
  emitRun(runId);

  const adapter = getAdapter(vendor);
  const mock = adapter.isMock();
  let reserved = 0;
  // spend of items that finished before another item of this node failed (they were billed)
  let partialCost = 0;
  // a retried node keeps what it already spent, and its finished items
  const priorCost = node.costUsd ?? 0;
  const finished = new Map(nodeArtifacts(nodeId).filter((a) => a.kind === "image" || a.kind === "video").map((a) => [`${a.kind}:${a.shotId ?? "_"}`, a]));
  try {
    const brief = parse<Brief>(run.briefSnapshot, {} as Brief);
    const style = parse<StyleSettings>(run.styleSnapshot, {} as StyleSettings);
    const upstream = resolveUpstream(runId, parse<string[]>(node.deps, []), h);
    const template = getVersionContent(stage, node.promptVersion);
    const compiled = compileStagePrompts(stage, template, brief, style, upstream, node.mode === "directed" ? "directed" : "creative");
    // the brief's uploads: per item, replace the generated image or add a strong reference
    const assetUses: (AssetUse | null)[] = def.kind === "image" ? compiled.map((_, i) => assetUseFor(stage, i, brief.assets)) : [];
    const prompts = compiled.map((p, i) => {
      const use = assetUses[i];
      if (use?.kind === "replace") return { ...p, text: REPLACED_PROMPT };
      if (use?.kind === "reference") return { ...p, text: p.text + referenceNote(stage, use.images.length) };
      return p;
    });
    updateNode(nodeId, { prompts: JSON.stringify(prompts), inputHash: sha(prompts.map((p) => p.text)), isMock: mock ? 1 : 0 });

    const shotSecs = prompts.map((p) => {
      const s = (upstream.script?.shots as any[] | undefined)?.find((x) => x.id === p.shotId);
      return Math.max(MODELS[vendor].video?.pricing.minClipSec ?? 3, Number(s?.durationSec) || 4); // each video model has a minimum clip length
    });
    const est = estimateNodeCost(stage, vendor, prompts.filter((_, i) => assetUses[i]?.kind !== "replace"), shotSecs);
    if (!h.guard.allow(est)) {
      updateNode(nodeId, { status: "cancelled", error: h.guard.reason, finishedAt: Date.now() });
      h.controller.abort();
      return;
    }
    reserved = est;

    const ctx = { runId, nodeId };
    let cost = 0;
    let tokensIn = 0;
    let tokensOut = 0;
    let retries = 0;
    let ttftMs: number | undefined;
    let output: unknown = null;
    let schemaValid: number | null = null;
    const aspect = String(briefVars(brief, style).aspectRatio);

    if (def.kind === "text") {
      const p = prompts[0];
      const res = await adapter.generateStructured(
        { system: p.system, prompt: p.text, schemaName: stage, stageId: stage, ctx, signal, meta: { brief, upstream } },
        def.schema!,
      );
      output = res.data;
      cost = res.costUsd;
      tokensIn = res.tokensIn;
      tokensOut = res.tokensOut;
      retries = res.retries;
      ttftMs = res.ttftMs;
      schemaValid = 1;
    } else if (def.kind === "image") {
      const imgs = upstreamImages(parse<string[]>(node.deps, []), { ...upstream, productName: brief.product } as any);
      const limit = pLimit(3);
      const results = await settleAll(
        prompts.map((p, i) =>
          limit(async () => {
            const use = assetUses[i];
            const done = finished.get(`image:${p.shotId ?? "_"}`);
            if (done) return { shotId: p.shotId, artifactId: done.id, r: { costUsd: 0, retries: 0, latencyMs: 0 } }; // made by an earlier attempt of this node
            const artId = randomUUID();
            const member = def.perCharacter ? castOf(upstream.character).find((c) => c.id === p.shotId) : undefined;
            const location = def.perLocation ? locationsOf(upstream.scene).find((l) => l.id === p.shotId) : undefined;
            const label = member?.name ?? location?.name ?? (stage === "productImage" ? "Product" : undefined);
            const who = { ...(label ? { label } : {}), ...(member ? { characterId: member.id } : {}) };
            if (use?.kind === "replace") {
              // no vendor call: the uploaded file becomes this item's image (and flows downstream as a reference)
              uploadRef(use.image.path, use.image.mime); // fails clearly if the file is gone
              getDb().insert(artifacts).values({ id: artId, nodeId, kind: "image", shotId: p.shotId, path: use.image.path, mime: use.image.mime, meta: JSON.stringify({ provided: true, ...who }), createdAt: Date.now() }).run();
              return { shotId: p.shotId, artifactId: artId, r: { costUsd: 0, retries: 0, latencyMs: 0 } };
            }
            const own = use?.kind === "reference" ? use.images.map((x) => uploadRef(x.path, x.mime)) : [];
            const refs = [...own, ...referencesFor(stage, p.shotId, imgs, upstream)];
            const r = await adapter.generateImage({ prompt: p.text, aspectRatio: aspect, references: refs.length ? refs.map((x) => x.image) : undefined, stageId: stage, ctx, signal, meta: { label: `${def.short}${p.shotId ? " " + p.shotId : ""}` } });
            partialCost += r.costUsd;
            const name = saveMedia(r.bytes, r.mime);
            const imgMeta = { model: r.model, mock: r.mock, referenceArtifactIds: refs.map((x) => x.artifactId), ...(own.length ? { uploadReferences: own.length } : {}), ...who };
            getDb().insert(artifacts).values({ id: artId, nodeId, kind: "image", shotId: p.shotId, path: name, mime: r.mime, meta: JSON.stringify(imgMeta), createdAt: Date.now() }).run();
            return { shotId: p.shotId, artifactId: artId, r };
          }),
        ),
      );
      cost = results.reduce((a, x) => a + x.r.costUsd, 0);
      retries = results.reduce((a, x) => a + x.r.retries, 0);
      output = { items: results.map((x) => ({ shotId: x.shotId, artifactId: x.artifactId, latencyMs: x.r.latencyMs, costUsd: x.r.costUsd })) };
    } else {
      const imgs = upstreamImages(parse<string[]>(node.deps, []), { ...upstream, productName: brief.product } as any);
      const limit = pLimit(2);
      const results = await settleAll(
        prompts.map((p, i) =>
          limit(async () => {
            const done = finished.get(`video:${p.shotId ?? "_"}`);
            if (done) return { shotId: p.shotId, artifactId: done.id, name: done.path, inputs: String(parse<any>(done.meta, {}).inputs ?? "keyframe"), r: { costUsd: 0, retries: 0, latencyMs: 0 } };
            const first = p.shotId ? imgs.keyframes.get(p.shotId) : undefined;
            const sheets = referencesFor("video", p.shotId, imgs, upstream); // cast in the shot + product
            // if the vendor refuses an input image (Seedance: "may contain real person"), retry with fewer images
            const attempts = videoInputAttempts(first, sheets, imgs.product);
            const refused: string[] = [];
            let r: Awaited<ReturnType<typeof adapter.generateVideo>> | undefined;
            let used = attempts[0];
            for (const [k, a] of attempts.entries()) {
              try {
                r = await adapter.generateVideo({
                  prompt: p.text,
                  aspectRatio: aspect,
                  durationSec: shotSecs[i],
                  firstFrame: a.firstFrame?.image,
                  references: a.references.length ? a.references.map((x) => x.image) : undefined,
                  stageId: stage,
                  ctx,
                  signal,
                });
                used = a;
                break;
              } catch (e) {
                if (!(e instanceof RefusalError) || !INPUT_IMAGE_REFUSAL.test(e.message) || k === attempts.length - 1) throw e;
                refused.push(a.label);
              }
            }
            const res = r!;
            partialCost += res.costUsd;
            const name = saveMedia(res.bytes, res.mime);
            const artId = randomUUID();
            const meta = {
              model: res.model,
              mock: res.mock,
              seconds: res.seconds,
              inputs: used.label,
              ...(refused.length ? { refusedInputs: refused } : {}),
              firstFrameArtifactId: used.firstFrame?.artifactId ?? null,
              referenceArtifactIds: used.references.map((x) => x.artifactId),
            };
            getDb().insert(artifacts).values({ id: artId, nodeId, kind: "video", shotId: p.shotId, path: name, mime: res.mime, meta: JSON.stringify(meta), createdAt: Date.now() }).run();
            return { shotId: p.shotId, artifactId: artId, name, inputs: used.label, r: res };
          }),
        ),
      );
      cost = results.reduce((a, x) => a + x.r.costUsd, 0);
      retries = results.reduce((a, x) => a + x.r.retries, 0);
      const stitched = await stitchClips(results.map((x) => x.name));
      // stitched is the single clip itself when there is only one
      let finalPath = stitched && results.length > 1 ? stitched : null;
      const finalMeta: Record<string, unknown> = { stitched: !!finalPath };
      let endCard: string | undefined;
      const ec = brief.endCard;
      if (ec?.enabled) {
        const text = ec.text?.trim() || String(upstream.script?.tagline ?? "").trim();
        if (!stitched) endCard = results.length > 1 ? "skipped: the clips could not be stitched (is ffmpeg installed?)" : "skipped: no video";
        else {
          try {
            finalPath = await appendEndCard(stitched, { logoPath: ec.logo?.path ?? null, text, background: ec.background });
            finalMeta.endCard = { logo: !!ec.logo, text };
            endCard = "added";
          } catch (e) {
            endCard = `skipped: ${(e as Error).message}`; // the ad without the card is still a result
          }
        }
      }
      let stitchedArtifactId: string | null = null;
      if (finalPath) {
        stitchedArtifactId = randomUUID();
        getDb().insert(artifacts).values({ id: stitchedArtifactId, nodeId, kind: "video_final", shotId: null, path: finalPath, mime: "video/mp4", meta: JSON.stringify(finalMeta), createdAt: Date.now() }).run();
      }
      output = {
        stitched: (!!stitched && results.length > 1) || (results.length === 1 && !!stitched),
        stitchedArtifactId,
        ...(endCard ? { endCard } : {}),
        items: results.map((x) => ({ shotId: x.shotId, artifactId: x.artifactId, latencyMs: x.r.latencyMs, costUsd: x.r.costUsd, inputs: x.inputs })),
      };
    }

    updateNode(nodeId, {
      status: "success",
      output: output === null ? null : JSON.stringify(output),
      costUsd: priorCost + cost,
      tokensIn: tokensIn || null,
      tokensOut: tokensOut || null,
      ttftMs: ttftMs ?? null,
      retries,
      schemaValid,
      latencyMs: Date.now() - t0,
      finishedAt: Date.now(),
      error: null,
    });
    h.guard.record(cost, reserved);
    reserved = 0;
    updateRun(runId, { spendUsd: h.guard.spent });
    if (h.guard.aborted) h.controller.abort();
  } catch (err: any) {
    // items that finished were billed even though the node failed: book them so spend stays true
    h.guard.record(partialCost, reserved);
    if (partialCost) updateRun(runId, { spendUsd: h.guard.spent });
    const base = { latencyMs: Date.now() - t0, finishedAt: Date.now(), costUsd: priorCost + partialCost };
    if (err instanceof CancelledError || signal.aborted) {
      updateNode(nodeId, { ...base, status: "cancelled", error: h.guard.aborted ? h.guard.reason : "Run cancelled" });
    } else if (err instanceof RefusalError) {
      updateNode(nodeId, { ...base, status: "refused", error: err.message });
    } else if (err instanceof SchemaError) {
      updateNode(nodeId, { ...base, status: "failed", schemaValid: 0, error: err.message });
    } else {
      updateNode(nodeId, { ...base, status: "failed", error: String(err?.message ?? err).slice(0, 500) });
    }
  } finally {
    emitRun(runId);
  }
}

export { nodeSummary, staleSet };
export function stageNodeFilter(runId: string, stage: string) {
  return getDb().select().from(stageNodes).where(and(eq(stageNodes.runId, runId), eq(stageNodes.stage, stage))).all();
}
