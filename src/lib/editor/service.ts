import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { directorRuns, editorProjects } from "@/lib/db/schema";
import { spawnSync } from "node:child_process";
import { findFfmpeg, mediaPath } from "@/lib/media";
import { probeVideo, END_CARD_SECONDS } from "@/lib/endcard";
import { endCardText } from "@/lib/pipeline/assets";
import { PlanError } from "@/lib/pipeline/planner";
import { directorSnapshot } from "@/lib/director/service";
import { isDirectorActive } from "@/lib/director/runner";
import { renderDoc } from "./render";
import { layout, sanitize, type EditClip, type EditDoc, type Transition } from "./timeline";

export interface BinItem {
  path: string;
  kind: "video" | "audio";
  name: string;
  seconds?: number;
  /** where it came from: a take of the run or an upload */
  source: "take" | "upload";
}
export interface RenderItem {
  version: number;
  path: string;
  seconds: number;
  createdAt: number;
}

const parse = <T>(s: string | null | undefined, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};

/** Length of a video or audio file in data/media (s), 0 when unknown. */
const seconds = (name: string): number => {
  const bin = findFfmpeg();
  if (!bin || !fs.existsSync(mediaPath(name))) return 0;
  const v = probeVideo(bin, mediaPath(name))?.duration;
  if (v) return Math.round(v * 1000) / 1000;
  // an audio file has no video stream: read the duration line itself
  const s = `${spawnSync(bin, ["-hide_banner", "-i", mediaPath(name)], { encoding: "utf8", timeout: 15000 }).stderr ?? ""}`;
  const d = /Duration: (\d+):(\d+):([\d.]+)/.exec(s);
  return d ? Math.round((Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3])) * 1000) / 1000 : 0;
};

const TRANSITION_OF: Record<string, { t: Transition; sec: number }> = { dissolve: { t: "dissolve", sec: 0.5 }, whip_pan: { t: "whip", sec: 0.25 } };

/** The run's own cut as an editor document: each scene's chosen take with the editor's kept pieces, its cuts, grade and end card. */
export function docFromRun(runId: string): EditDoc {
  const snap = directorSnapshot(runId);
  if (!snap) throw new PlanError("Run not found");
  const brief = snap.brief;
  const clips: EditClip[] = [];
  for (const sh of snap.shots) {
    const clip = sh.currentClip;
    if (!clip?.path) continue;
    const srcSec = seconds(clip.path) || clip.seconds || 0;
    const segs: { editIn: number; screenSec: number }[] = sh.edit?.segments?.length ? sh.edit.segments : [{ editIn: 0, screenSec: srcSec }];
    segs.forEach((g, k) => {
      const last = k === segs.length - 1;
      const tr = last ? TRANSITION_OF[sh.shot.cutToNext] : undefined;
      clips.push({
        id: randomUUID().slice(0, 8),
        src: clip.path,
        label: `${sh.shot.id}${segs.length > 1 ? ` · part ${k + 1}` : ""}`,
        srcSec,
        in: g.editIn,
        out: Math.min(srcSec || g.editIn + g.screenSec, g.editIn + g.screenSec),
        speed: 1,
        volume: 1,
        transition: tr?.t ?? "cut",
        transitionSec: tr?.sec ?? 0.5,
      });
    });
  }
  if (clips.length) clips[clips.length - 1].transition = "cut";
  const ec = brief?.endCard;
  const doc: EditDoc = {
    v: 1,
    aspect: (brief?.aspectRatio as EditDoc["aspect"]) ?? "16:9",
    grade: (snap.script?.grade as EditDoc["grade"]) ?? "neutral",
    clips,
    texts: [],
    endCard: { enabled: !!ec?.enabled, seconds: END_CARD_SECONDS, logoPath: ec?.logo?.path ?? null, text: ec?.enabled ? endCardText(ec, snap.script?.tagline) : "" },
    ambient: { volume: 1 },
    music: { path: null, name: "", at: 0, offset: 0, volume: 0.8, fadeIn: 0.5, fadeOut: 1.5 },
    anc: { enabled: false, at: 0, duckDb: 18, muffle: true, ramp: 0.5, musicBefore: 0.15 },
  };
  // a first guess for the noise-cancelling moment: just under half way through the cut
  doc.anc.at = Math.round(layout(doc).shotsSec * 0.45 * 10) / 10;
  return doc;
}

/** Every successful take of the run (choices, regenerations and re-rolls), newest first. */
function runTakes(runId: string): BinItem[] {
  const snap = directorSnapshot(runId);
  if (!snap) return [];
  const out: BinItem[] = [];
  for (const sh of snap.shots) {
    let take = 0;
    let reroll = 0;
    sh.videos
      .filter((v: any) => v.status === "success" && v.output?.path)
      .forEach((v: any) => {
        if (out.some((x) => x.path === v.output.path)) return;
        const kind = v.reroll ? `re-roll ${++reroll}` : `take ${++take}`;
        out.push({ path: v.output.path, kind: "video", name: `${sh.shot.id} · ${kind}${v.output.path === sh.currentClip?.path ? " (in the ad)" : ""}`, seconds: seconds(v.output.path) || v.output.seconds, source: "take" });
      });
  }
  return out;
}

function row(runId: string) {
  return getDb().select().from(editorProjects).where(eq(editorProjects.id, runId)).get();
}

/** The editor's project for a run, made from the run's cut the first time. */
export function getEditor(runId: string) {
  const run = getDb().select({ id: directorRuns.id, name: directorRuns.name, status: directorRuns.status, finalPath: directorRuns.finalPath }).from(directorRuns).where(eq(directorRuns.id, runId)).get();
  if (!run) throw new PlanError("Run not found");
  let r = row(runId);
  if (!r) {
    if (run.status !== "completed") throw new PlanError("Open the editor once the run has finished");
    const now = Date.now();
    getDb().insert(editorProjects).values({ id: runId, runId, doc: JSON.stringify(docFromRun(runId)), bin: "[]", renders: "[]", createdAt: now, updatedAt: now }).run();
    r = row(runId)!;
  }
  return {
    run,
    doc: parse<EditDoc>(r.doc, docFromRun(runId)),
    bin: [...runTakes(runId), ...parse<BinItem[]>(r.bin, []).map((b) => (b.seconds ? b : { ...b, seconds: seconds(b.path) }))],
    renders: parse<RenderItem[]>(r.renders, []),
    updatedAt: r.updatedAt,
    rendering: rendering.has(runId),
  };
}

export function saveDoc(runId: string, doc: EditDoc): EditDoc {
  if (!row(runId)) getEditor(runId);
  const clean = sanitize(doc);
  for (const c of clean.clips) if (!fs.existsSync(mediaPath(c.src))) throw new PlanError(`The clip ${c.label} is missing from data/media`);
  getDb().update(editorProjects).set({ doc: JSON.stringify(clean), updatedAt: Date.now() }).where(eq(editorProjects.id, runId)).run();
  return clean;
}

/** Puts the run's own cut back on the timeline (uploads and renders are kept). */
export function resetDoc(runId: string): EditDoc {
  if (!row(runId)) getEditor(runId);
  const doc = docFromRun(runId);
  getDb().update(editorProjects).set({ doc: JSON.stringify(doc), updatedAt: Date.now() }).where(eq(editorProjects.id, runId)).run();
  return doc;
}

export function addToBin(runId: string, item: { path: string; kind: "video" | "audio"; name: string }): BinItem {
  if (!row(runId)) getEditor(runId);
  if (!fs.existsSync(mediaPath(item.path))) throw new PlanError("The uploaded file was not found");
  const entry: BinItem = { ...item, name: item.name.slice(0, 120), seconds: seconds(item.path), source: "upload" };
  const bin = parse<BinItem[]>(row(runId)!.bin, []);
  getDb().update(editorProjects).set({ bin: JSON.stringify([...bin, entry]) }).where(eq(editorProjects.id, runId)).run();
  return entry;
}

const rendering = new Set<string>();

/** Renders the saved document (ffmpeg only, $0) and keeps it as the next version. */
export async function renderEditor(runId: string, doc?: EditDoc): Promise<RenderItem> {
  if (isDirectorActive(runId)) throw new PlanError("Wait until the run has finished");
  if (rendering.has(runId)) throw new PlanError("A render of this project is already running");
  const clean = doc ? saveDoc(runId, doc) : getEditor(runId).doc;
  rendering.add(runId);
  try {
    const out = await renderDoc(clean);
    const renders = parse<RenderItem[]>(row(runId)!.renders, []);
    const item: RenderItem = { version: (renders.at(-1)?.version ?? 0) + 1, path: out.path, seconds: out.seconds, createdAt: Date.now() };
    getDb().update(editorProjects).set({ renders: JSON.stringify([...renders, item]) }).where(eq(editorProjects.id, runId)).run();
    return item;
  } finally {
    rendering.delete(runId);
  }
}

/** Finished Director runs, for the editor's run picker. */
export function editableRuns() {
  const runs = getDb().select({ id: directorRuns.id, name: directorRuns.name, status: directorRuns.status, finalPath: directorRuns.finalPath, createdAt: directorRuns.createdAt }).from(directorRuns).all();
  const projects = getDb().select({ id: editorProjects.id, updatedAt: editorProjects.updatedAt, renders: editorProjects.renders }).from(editorProjects).all();
  return runs
    .filter((r) => r.status === "completed" && r.finalPath)
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((r) => {
      const p = projects.find((x) => x.id === r.id);
      return { ...r, edited: p ? { updatedAt: p.updatedAt, renders: parse<RenderItem[]>(p.renders, []).length } : null };
    });
}
