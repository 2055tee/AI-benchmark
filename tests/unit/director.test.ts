import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

// own data folder, so this file never clashes with the legacy integration tests
process.env.DATA_DIR = ".test-data-director";

import { ensureBooted } from "@/lib/boot";
import { createBrief, listBriefs } from "@/lib/pipeline/service";
import { isDirectorActive, videoLadder } from "@/lib/director/runner";
import { addNote, createDirectorRun, directorSnapshot, estimateDirector, directorConfig, rerollFromNote, resumeDirector } from "@/lib/director/service";
import { normalizeScript, shotRange } from "@/lib/director/script";
import { transitionGraph } from "@/lib/director/stitch";
import { directorMockScript } from "@/lib/providers/mock-director";
import { fromWire } from "@/lib/director/script";
import { directorScriptSchema } from "@/lib/director/schemas";
import { findFfmpeg } from "@/lib/media";

/** The mock director's script as Claude would write it, parsed into the stored shape. */
const mockScript = (ctx: Parameters<typeof directorMockScript>[0]) => directorScriptSchema.parse(fromWire(directorMockScript(ctx)));

const VENDORS = { script: "anthropic", image: "openai", video: "bytedance" } as const;

async function waitIdle(runId: string, ms = 60000) {
  const t0 = Date.now();
  while (isDirectorActive(runId)) {
    if (Date.now() - t0 > ms) throw new Error("run did not finish");
    await new Promise((r) => setTimeout(r, 20));
  }
}

let briefId: string;

beforeAll(() => {
  fs.rmSync(path.resolve(process.cwd(), ".test-data-director"), { recursive: true, force: true });
  ensureBooted();
  briefId = listBriefs()[0].id;
});

describe("Director pipeline: helpers", () => {
  it("shot range is at least 4 s and inside the video model's clips", () => {
    expect(shotRange(3, 15)).toEqual({ min: 3, max: 10 });
    expect(shotRange(4, 30)).toEqual({ min: 4, max: 10 });
    expect(shotRange(5, 6)).toEqual({ min: 5, max: 6 });
  });

  it("normalizeScript keeps the director's screen time, makes the clip long enough, fixes ids", () => {
    const raw = mockScript({ durationSec: 12, range: { min: 4, max: 10 } });
    // a 0.8 s flash cut from a too-short clip request
    Object.assign(raw.shots[0], { durationSec: 2.4, screenSec: 0.8, editIn: 1.5 });
    // a clip longer than the model allows, and a window that runs past the clip end
    Object.assign(raw.shots[1], { durationSec: 40, screenSec: 3, editIn: 9 });
    raw.shots[0].characterIds = ["c1", "ghost"];
    raw.shots[0].locationId = "nowhere";
    raw.shots[raw.shots.length - 1].cutToNext = "dissolve";
    const s = normalizeScript(raw, { min: 4, max: 10 });
    expect(s.shots[0]).toMatchObject({ durationSec: 4, screenSec: 0.8, editIn: 1.5 });
    expect(s.shots[1]).toMatchObject({ durationSec: 10, screenSec: 3, editIn: 7 });
    expect(s.shots[0].characterIds).toEqual(["c1"]);
    expect(s.shots[0].locationId).toBe(s.locations[0].id);
    expect(s.shots.at(-1)!.cutToNext).toBe("none");
  });

  it("stitching trims every clip to the director's on-screen window", async () => {
    if (!findFfmpeg()) return;
    const { saveMedia } = await import("@/lib/media");
    const { stitchWithCuts } = await import("@/lib/director/stitch");
    const clip = saveMedia(fs.readFileSync(path.resolve("assets/placeholder-openai.mp4")), "video/mp4");
    const st = await stitchWithCuts(
      [
        { name: clip, cutToNext: "hard_cut", trimIn: 0.2, trimSec: 0.6 },
        { name: clip, cutToNext: "none", trimIn: 0.5, trimSec: 0.8 },
      ],
      "16:9",
    );
    expect(st!.seconds).toBeGreaterThan(1.2);
    expect(st!.seconds).toBeLessThan(1.7);
  });

  it("transition graph: hard cuts concat, dissolves crossfade and shorten the ad", () => {
    const g = transitionGraph([4, 4, 4], ["cut_on_action", "dissolve", "none"]);
    expect(g.graph).toContain("concat=n=2");
    expect(g.graph).toContain("xfade=transition=fade:duration=0.50:offset=7.500");
    expect(g.total).toBeCloseTo(11.5);
  });

  it("video ladder drops images of people before giving up on images", () => {
    const img = (label: string) => ({ bytes: Buffer.from(""), mime: "image/png", label });
    const l = videoLadder(img("kf"), [img("person")], [img("product")]);
    expect(l.map((x) => x.label)).toEqual(["references + keyframe as a guide", "references without people", "text only"]);
    // the keyframe is a guide among the references, never the forced first frame
    expect(l.every((x) => !("firstFrame" in x))).toBe(true);
    expect(l[0].references.map((r) => r.label)).toEqual(["kf", "product", "person"]);
    expect(l[1].references.map((r) => r.label)).toEqual(["product"]);
    expect(l[1].needsIdentityText).toBe(true);
  });

  it("estimate covers script, checks, images and video", () => {
    const brief = listBriefs()[0];
    const e = estimateDirector(brief, directorConfig({ briefId: brief.id, vendors: { ...VENDORS } }));
    expect(e.lines).toHaveLength(5);
    expect(e.totalUsd).toBeGreaterThan(0);
  });
});

describe("Director pipeline: full mock run", () => {
  let runId: string;

  it("runs script -> references -> checks -> breakdown -> keyframes -> video -> stitch", async () => {
    runId = createDirectorRun({ briefId, vendors: { ...VENDORS }, runCapUsd: 50 }).runId;
    await waitIdle(runId);
    const snap = directorSnapshot(runId)!;
    expect(snap.run.error).toBeNull();
    expect(snap.run.status).toBe("completed");
    expect(snap.script!.shots.length).toBeGreaterThan(0);
    for (const sh of snap.script!.shots) {
      // Seedance clips: 4-10 s generated; the on-screen part fits inside the clip
      expect(sh.durationSec).toBeGreaterThanOrEqual(4);
      expect(sh.durationSec).toBeLessThanOrEqual(10);
      expect(sh.editIn + sh.screenSec).toBeLessThanOrEqual(sh.durationSec + 1e-9);
    }
    // the director cut it quick: more shots than 4 s clips would allow, screen time adds up to the brief
    const screen = snap.script!.shots.reduce((a, x) => a + x.screenSec, 0);
    expect(screen).toBeLessThanOrEqual(snap.brief!.durationSec + 1e-9);
    expect(screen).toBeGreaterThanOrEqual(snap.brief!.durationSec - 2.5);
    // every reference and keyframe has a chosen image
    for (const r of snap.references) expect(r.choice?.path).toBeTruthy();
    for (const s of snap.shots) {
      expect(s.keyframe?.choice?.path).toBeTruthy();
      expect(s.currentClip?.path).toBeTruthy();
    }
    // a character sheet was written for every character
    for (const r of snap.references.filter((x) => x.kind === "character")) expect(r.sheet?.sheet).toBeTruthy();
    const st = snap.stitches.at(-1)!;
    if (findFfmpeg()) expect(st.output?.path).toBeTruthy();
    else expect(st.output?.error).toMatch(/ffmpeg/);
    expect(snap.run.spendUsd).toBeGreaterThan(0);
  });

  it("a failed check regenerates once with the fix, and the passing attempt is used", async () => {
    const b = createBrief({ name: "Check test", product: "[[mockfail:check]] Glow serum", audience: "adults", tone: "calm", durationSec: 8, aspectRatio: "16:9", brandNotes: "" });
    const id = createDirectorRun({ briefId: b.id, vendors: { ...VENDORS }, runCapUsd: 50 }).runId;
    await waitIdle(id);
    const snap = directorSnapshot(id)!;
    expect(snap.run.status).toBe("completed");
    const product = snap.references.find((r) => r.kind === "product")!;
    expect(product.attempts!).toHaveLength(2);
    expect(product.attempts![0]!.check!.items.some((x: any) => !x.ok)).toBe(true);
    expect(product.attempts![1]!.prompt).toContain("CORRECTIONS FROM THE DIRECTOR'S REVIEW");
    expect(product.choice).toMatchObject({ attempt: 2, passed: true, flagged: false });
  });

  it("a human note re-rolls only that shot and re-stitches the ad", async () => {
    const before = directorSnapshot(runId)!;
    const shot = before.shots[0].shot.id;
    const otherClips = before.shots.slice(1).map((s) => s.currentClip?.path);
    const { id: noteId } = addNote(runId, { shotId: shot, timeSec: 1.5, text: "The bottle label is wrong" });
    rerollFromNote(runId, noteId, "keyframe");
    await waitIdle(runId);
    const after = directorSnapshot(runId)!;
    expect(after.run.status).toBe("completed");
    expect(after.notes.find((n) => n.id === noteId)?.status).toBe("rerolled");
    const s0 = after.shots[0];
    expect(s0.videos.some((v) => v.reroll && v.status === "success")).toBe(true);
    expect(s0.videos.find((v) => v.reroll)!.prompt).toContain("The bottle label is wrong");
    expect(s0.currentClip?.path).not.toBe(before.shots[0].currentClip?.path);
    expect(after.shots.slice(1).map((s) => s.currentClip?.path)).toEqual(otherClips);
    expect(after.stitches.length).toBe(before.stitches.length + 1);
  });

  it("an open note can be edited, and the re-roll uses the edited text; a note that made a take cannot change", async () => {
    const { updateNote } = await import("@/lib/director/service");
    const shot = directorSnapshot(runId)!.shots[0].shot.id;
    const { id: noteId } = addNote(runId, { shotId: shot, text: "the girl takes it out of thin air" });
    expect(() => updateNote(runId, noteId, "   ")).toThrow(/Write what should change/);
    updateNote(runId, noteId, "Mai takes the second bottle from the fridge with her right hand");
    expect(directorSnapshot(runId)!.notes.find((n) => n.id === noteId)?.text).toBe("Mai takes the second bottle from the fridge with her right hand");
    rerollFromNote(runId, noteId, "video");
    await waitIdle(runId);
    const after = directorSnapshot(runId)!;
    const prompts = after.shots[0].videos.filter((v) => v.reroll).map((v) => v.prompt ?? "");
    expect(prompts.some((p) => p.includes("Mai takes the second bottle from the fridge"))).toBe(true);
    expect(prompts.some((p) => p.includes("thin air"))).toBe(false);
    expect(() => updateNote(runId, noteId, "something else")).toThrow(/already made a take/);
    expect(() => updateNote(runId, "nope", "x")).toThrow(/Note not found/);
  });

  it("all open notes of one scene go into one re-roll, together; another scene's note waits", async () => {
    const before = directorSnapshot(runId)!;
    const [a, b] = [before.shots[0].shot.id, before.shots[1].shot.id];
    const n1 = addNote(runId, { shotId: a, text: "Mai takes the bottle from the fridge" }).id;
    const n2 = addNote(runId, { shotId: a, text: "Lay the opener down on the table" }).id;
    const other = addNote(runId, { shotId: b, text: "A note on another scene" }).id;
    const videosBefore = before.shots[0].videos.filter((v) => v.reroll).length;
    rerollFromNote(runId, n2, "video");
    await waitIdle(runId);
    const after = directorSnapshot(runId)!;
    const status = (id: string) => after.notes.find((n) => n.id === id)?.status;
    expect([status(n1), status(n2), status(other)]).toEqual(["rerolled", "rerolled", "open"]);
    // one new take for the scene, carrying both notes as a numbered list
    const rerolls = after.shots[0].videos.filter((v) => v.reroll);
    expect(rerolls.length).toBe(videosBefore + 1);
    const prompt = rerolls.at(-1)!.prompt ?? "";
    expect(prompt).toContain("HUMAN REVIEWER'S NOTES ON THE LAST VERSION OF THIS SHOT (fix all of them)");
    expect(prompt).toContain("1. Mai takes the bottle from the fridge");
    expect(prompt).toContain("2. Lay the opener down on the table");
    expect(prompt).not.toContain("A note on another scene");
    const { getDb } = await import("@/lib/db/client");
    const { directorSteps } = await import("@/lib/db/schema");
    const { eq } = await import("drizzle-orm");
    const check = getDb().select().from(directorSteps).where(eq(directorSteps.runId, runId)).all().find((x) => x.step === "videocheck" && x.key.startsWith(`reroll:${n2}`))!;
    expect(check.prompt?.match(/REVIEWER'S FIX/g)).toHaveLength(2);
    const { deleteNote } = await import("@/lib/director/service");
    deleteNote(runId, other);
  });

  it("has no spend cap: a tiny runCapUsd is ignored, spend is still tracked, and resume never repeats a finished step", async () => {
    const id = createDirectorRun({ briefId, vendors: { ...VENDORS }, runCapUsd: 0.5 }).runId;
    await waitIdle(id);
    const done = directorSnapshot(id)!;
    expect(done.run.status).toBe("completed");
    expect(done.run.config.runCapUsd).toBeUndefined();
    expect(done.run.spendUsd).toBeGreaterThan(0.5);
    expect(done.run.estimate?.totalUsd).toBeGreaterThan(0);
    expect(done.steps.filter((s) => s.key === "script:draft").length).toBe(1);
    resumeDirector(id);
    await waitIdle(id);
    const again = directorSnapshot(id)!;
    expect(again.steps.filter((s) => s.key === "script:draft").length).toBe(1);
    expect(again.run.spendUsd).toBeCloseTo(done.run.spendUsd, 6);
  });
});

describe("Director pipeline: video-model re-run", () => {
  it("reuses script, references and keyframes at $0 and only makes new clips", async () => {
    const { rerunWithVideo } = await import("@/lib/director/service");
    const src = createDirectorRun({ briefId, vendors: { ...VENDORS }, runCapUsd: 50 }).runId;
    await waitIdle(src);
    const id = rerunWithVideo(src, "gemini").runId;
    await waitIdle(id);
    const a = directorSnapshot(src)!;
    const b = directorSnapshot(id)!;
    expect(b.run.status).toBe("completed");
    expect(b.run.config.vendors.video).toBe("gemini");
    expect(b.script).toEqual(a.script);
    expect(b.shots.map((s) => s.keyframe?.choice?.path)).toEqual(a.shots.map((s) => s.keyframe?.choice?.path));
    const paid = b.steps.filter((s) => s.costUsd > 0).map((s) => s.step);
    expect(new Set(paid)).toEqual(new Set(["video", "videocheck", "edit"]));
    expect(b.shots.every((s) => s.currentClip?.path && s.currentClip.path !== a.shots.find((x) => x.shot.id === s.shot.id)?.currentClip?.path)).toBe(true);
  });
});

describe("Director pipeline: product and packaging consistency", () => {
  it("the storyboard sheet is checked against the approved references and cut into one panel per shot", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { directorSteps } = await import("@/lib/db/schema");
    const { and, eq, like } = await import("drizzle-orm");
    const id = createDirectorRun({ briefId, vendors: { ...VENDORS }, runCapUsd: 50, unit: "shot" }).runId;
    await waitIdle(id);
    const snap = directorSnapshot(id)!;
    expect(snap.run.status).toBe("completed");
    const productShot = snap.script!.shots.find((s) => s.productVisible)!;
    const check = getDb()
      .select()
      .from(directorSteps)
      .where(and(eq(directorSteps.runId, id), like(directorSteps.key, "keyframe:board:1:check:1")))
      .get()!;
    expect(check.prompt).toContain("APPROVED references");
    expect(check.prompt).toContain("the product:");
    expect(check.prompt).toContain(`(${productShot.id})`);
    // one image call for the whole ad, and every shot gets its own panel from it
    const sheetCalls = snap.steps.filter((x) => x.key.startsWith("keyframe:board:1:image:")).length;
    expect(sheetCalls).toBeGreaterThanOrEqual(1);
    expect(snap.steps.filter((x) => x.step === "keyframe" && !x.key.startsWith("keyframe:board:")).length).toBe(0);
    const panels = snap.shots.map((s: any) => s.keyframe?.choice);
    expect(panels.every((c: any) => c?.source === "storyboard" && c.path)).toBe(true);
    // mock images are SVG, which ffmpeg cannot cut: then every shot falls back to the whole sheet (real images are cut)
    expect((snap as any).storyboard[0].choice.path).toBeTruthy();
  });
});

describe("Director pipeline: video-only re-roll without the keyframe", () => {
  it("makes a new clip from the references, with no image calls", async () => {
    const id = createDirectorRun({ briefId, vendors: { script: "anthropic", image: "openai", video: "gemini" }, runCapUsd: 50 }).runId;
    await waitIdle(id);
    const before = directorSnapshot(id)!;
    const shot = before.shots[0].shot.id;
    const { id: noteId } = addNote(id, { shotId: shot, text: "The package must be the clear tray" });
    rerollFromNote(id, noteId, "video-no-keyframe");
    await waitIdle(id);
    const after = directorSnapshot(id)!;
    expect(after.run.status).toBe("completed");
    const re = after.shots[0].videos.find((v) => v.reroll && v.status === "success")!;
    expect(re.output!.inputs).not.toBe("keyframe as first frame");
    expect(re.prompt).toContain("The package must be the clear tray");
    const imageCalls = (s: typeof after) => s.steps.filter((x) => x.step === "keyframe" || x.step === "reference").length;
    expect(imageCalls(after)).toBe(imageCalls(before));
    expect(after.stitches.length).toBe(before.stitches.length + 1);
  });
});

describe("Director pipeline: scene review (moment, box, reference image)", () => {
  it("a note pins a moment and a box in the scene's clip; the redo prompt, the references and the check all use it", async () => {
    const { saveMedia } = await import("@/lib/media");
    const id = createDirectorRun({ briefId, vendors: { script: "anthropic", image: "openai", video: "gemini" }, runCapUsd: 50 }).runId;
    await waitIdle(id);
    const before = directorSnapshot(id)!;
    const unit = before.shots[0];
    // a 1x1 PNG stands in for the correct product photo
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const refPath = saveMedia(png, "image/png");
    const { id: noteId } = addNote(id, {
      shotId: unit.shot.id,
      text: "The label is wrong",
      clipPath: unit.currentClip!.path,
      clipTimeSec: 1.2,
      box: { x: 0.05, y: 0.05, w: 0.2, h: 0.2 },
      ref: { path: refPath, mime: "image/png", label: "the product", scope: "all" },
    });
    const note = directorSnapshot(id)!.notes.find((n: any) => n.id === noteId)!;
    expect(note.detail.clipTimeSec).toBe(1.2);
    expect(note.detail.ref?.scope).toBe("all");
    if (findFfmpeg()) expect(note.detail.framePath).toBeTruthy();
    // opened with "Go to" and moved: a new moment and box redraw the marked frame; the clip and the reference stay
    const { updateNote } = await import("@/lib/director/service");
    updateNote(id, noteId, { text: "The label is wrong", clipTimeSec: 0.7, timeSec: 0.7, box: { x: 0.6, y: 0.05, w: 0.3, h: 0.3 } });
    const moved = directorSnapshot(id)!.notes.find((n: any) => n.id === noteId)!;
    expect(moved.detail).toMatchObject({ clipTimeSec: 0.7, clipPath: unit.currentClip!.path, box: { x: 0.6 }, ref: { scope: "all" } });
    if (findFfmpeg()) expect(moved.detail.framePath).not.toBe(note.detail.framePath);
    updateNote(id, noteId, { text: "The label is wrong", clipTimeSec: 1.2, timeSec: 1.2, box: { x: 0.05, y: 0.05, w: 0.2, h: 0.2 } });
    rerollFromNote(id, noteId, "video");
    await waitIdle(id);
    const after = directorSnapshot(id)!;
    expect(after.run.status).toBe("completed");
    const re = after.shots[0].videos.find((v) => v.reroll && v.status === "success")!;
    expect(re.prompt).toContain("the problem was at 1.2 s of the clip, in the upper left of the frame");
    const { getDb } = await import("@/lib/db/client");
    const { directorSteps, artifacts } = await import("@/lib/db/schema");
    const { eq } = await import("drizzle-orm");
    const checks = getDb().select().from(directorSteps).where(eq(directorSteps.runId, id)).all().filter((x) => x.step === "videocheck" && x.key.startsWith(`reroll:${noteId}`));
    expect(checks.length).toBeGreaterThan(0);
    expect(checks[0].prompt).toContain("REVIEWER'S FIX");
    const step = getDb().select().from(directorSteps).where(eq(directorSteps.key, re.key)).get()!;
    const art = getDb().select().from(artifacts).where(eq(artifacts.nodeId, step.id)).get();
    expect(art).toBeTruthy();
  });

  it("reviewer images: the scene's own, plus every-scene ones, newest first, at most two", async () => {
    const { reviewerRefs } = await import("@/lib/director/runner");
    const P = await import("@/lib/director/prompts");
    const r = (path: string, scope: "scene" | "all") => ({ path, mime: "image/png", label: "the product", scope });
    const notes = [
      { shotId: "s1", createdAt: 1, detail: { ref: r("a", "scene") } },
      { shotId: "s2", createdAt: 2, detail: { ref: r("b", "scene") } },
      { shotId: "s3", createdAt: 3, detail: { ref: r("c", "all") } },
      { shotId: "s1", createdAt: 4, detail: {} },
    ];
    expect(reviewerRefs(notes, "s1").map((x) => x.path)).toEqual(["c", "a"]);
    expect(reviewerRefs(notes, "s2").map((x) => x.path)).toEqual(["c", "b"]);
    expect(reviewerRefs(notes, "s9").map((x) => x.path)).toEqual(["c"]);
    expect(P.boxWhere({ x: 0.7, y: 0.75, w: 0.1, h: 0.1 })).toBe("the lower right of the frame (a small area)");
    expect(P.boxWhere({ x: 0.3, y: 0.3, w: 0.4, h: 0.4 })).toBe("the centre of the frame (a medium area)");
  });
});

describe("Director pipeline: the editor watches every clip", () => {
  it("cuts each shot from what the clip shows, and re-watches a re-rolled clip", async () => {
    if (!findFfmpeg()) return;
    const id = createDirectorRun({ briefId, vendors: { script: "anthropic", image: "openai", video: "gemini" }, runCapUsd: 50 }).runId;
    await waitIdle(id);
    const snap = directorSnapshot(id)!;
    expect(snap.run.status).toBe("completed");
    for (const sh of snap.shots) {
      expect(sh.edit).toBeTruthy();
      expect(sh.edit!.screenSec).toBeGreaterThan(0);
      expect(sh.edit!.editIn + sh.edit!.screenSec).toBeLessThanOrEqual((sh.currentClip!.seconds || 2) + 0.2);
    }
    const edits = () => directorSnapshot(id)!.steps.filter((x) => x.step === "edit").length;
    const before = edits();
    const { id: noteId } = addNote(id, { shotId: snap.shots[0].shot.id, text: "redo" });
    rerollFromNote(id, noteId, "video");
    await waitIdle(id);
    expect(edits()).toBe(before + 1);
  });
});

describe("Director pipeline: scenes (one continuous take per scene)", () => {
  it("groups shots by place and moment, and splits takes the model cannot make", async () => {
    const { scenesOf } = await import("@/lib/director/script");
    const raw = mockScript({ durationSec: 12, range: { min: 4, max: 10 } });
    const s = normalizeScript(raw, { min: 4, max: 10 });
    s.shots.forEach((sh, i) => Object.assign(sh, { locationId: i < 3 ? "l1" : "l2", screenSec: 2, cutToNext: i === s.shots.length - 1 ? "none" : "cut_on_action" }));
    s.locations.push({ id: "l2", name: "balcony", description: "small balcony", timeOfDay: "morning", layout: "railing at the front", lighting: "soft daylight", spots: [] });
    s.shots.forEach((sh) => (sh.spotId = ""));
    const sc = scenesOf(s, { min: 4, max: 15 });
    // a new place starts a take, and one take films at most 2 shots (2026-12-08)
    const ids = s.shots.map((x) => x.id);
    expect(sc.map((x) => x.shotIds)).toEqual([ids.slice(0, 2), ids.slice(2, 3), ids.slice(3, 5), ids.slice(5)]);
    expect(sc[0].durationSec).toBe(5);
    expect(sc[0].cutToNext).toBe(s.shots[1].cutToNext);
    // a take longer than the model allows is split
    expect(scenesOf(s, { min: 4, max: 6 }).length).toBeGreaterThan(2);
  });

  it("makes one checked take per scene, keyframes only for scene openers, and stitches the scenes", async () => {
    const id = createDirectorRun({ briefId, vendors: { script: "anthropic", image: "openai", video: "gemini" }, runCapUsd: 50 }).runId;
    await waitIdle(id);
    const snap = directorSnapshot(id)!;
    expect(snap.run.status).toBe("completed");
    expect(snap.run.config.unit).toBe("scene");
    expect(snap.shots.length).toBeLessThan(snap.script!.shots.length);
    for (const u of snap.shots) {
      expect(u.scene?.shotIds.length).toBeGreaterThan(0);
      expect(u.keyframe?.choice?.path).toBeTruthy();
      expect(u.plan?.videoPrompt).toBeTruthy();
      expect(u.currentClip?.path).toBeTruthy();
      expect(u.videoChecks.length).toBeGreaterThan(0);
    }
    // every camera set-up has a checked keyframe (the first of each scene is the take's first frame)
    const keyframed = snap.steps.filter((x) => x.step === "choice" && /^keyframe:(?!board:)/.test(x.key)).length;
    expect(keyframed).toBe(snap.script!.shots.length);
    expect(snap.stitches.at(-1)!.output!.clips.length).toBe(snap.shots.length);
  });

  it("the reviewer rewrites a scene's script: steps and people change, timing and scene ids stay, the re-roll uses it", async () => {
    const { editSceneScript, revertSceneScript, rerollScene } = await import("@/lib/director/service");
    const id = createDirectorRun({ briefId, vendors: { script: "anthropic", image: "openai", video: "gemini" }, runCapUsd: 50 }).runId;
    await waitIdle(id);
    const before = directorSnapshot(id)!;
    const unit = before.shots[0];
    const shotId = unit.scene!.shotIds[0];
    const shot = before.script!.shots.find((x) => x.id === shotId)!;
    const other = before.script!.characters.find((c) => !shot.characterIds.includes(c.id));
    const steps = [
      { sec: 1.5, what: "She takes one bottle from the shelf with her right hand" },
      { sec: 1.5, what: other ? `${other.name} pushes the door shut with the back of the free hand` : "She pushes the door shut with the back of her free hand" },
    ];
    editSceneScript(id, unit.shot.id, [{ id: shotId, actionSteps: steps, characterIds: shot.characterIds }]);
    const after = directorSnapshot(id)!;
    const edited = after.script!.shots.find((x) => x.id === shotId)!;
    expect(edited.actionSteps.map((x) => x.what)).toEqual(steps.map((x) => x.what));
    // the action text is rebuilt from the steps; timing is untouched, so the scenes keep their ids and lengths
    expect(edited.action).toContain("She takes one bottle from the shelf with her right hand");
    expect(edited.screenSec).toBe(shot.screenSec);
    expect(after.shots.map((u) => [u.shot.id, u.shot.screenSec])).toEqual(before.shots.map((u) => [u.shot.id, u.shot.screenSec]));
    // someone named in a step joins the shot, so their reference image goes with the take
    if (other) expect(edited.characterIds).toContain(other.id);
    expect(after.scriptOriginal[shotId].actionSteps).toEqual(shot.actionSteps);
    // a re-roll with no notes: a new panel and a new clip from the rewritten script
    rerollScene(id, unit.shot.id, "keyframe");
    await waitIdle(id);
    const rolled = directorSnapshot(id)!;
    expect(rolled.run.status).toBe("completed");
    const take = rolled.shots[0].videos.filter((v) => v.reroll && v.status === "success").at(-1)!;
    expect(take.prompt).toContain("She takes one bottle from the shelf with her right hand");
    expect(take.prompt).not.toContain("HUMAN REVIEWER");
    expect(rolled.steps.some((x) => x.key.startsWith(`reroll:${unit.shot.id}-`) && x.key.includes(":keyframe:"))).toBe(true);
    expect(rolled.stitches.length).toBe(before.stitches.length + 1);
    // back to the director's version
    revertSceneScript(id, unit.shot.id);
    const back = directorSnapshot(id)!;
    expect(back.script!.shots.find((x) => x.id === shotId)!.actionSteps).toEqual(shot.actionSteps);
    expect(back.scriptOriginal).toEqual({});
    expect(() => editSceneScript(id, unit.shot.id, [{ id: "nope", actionSteps: steps, characterIds: [] }])).toThrow(/not a shot of/);

    // "Fix scene": the notes and the failed checks against the script; choices wait for the reviewer, nothing is saved yet
    const { fixScene, fixOptions, applySceneFix, discardSceneFix } = await import("@/lib/director/service");
    const { getDb } = await import("@/lib/db/client");
    const { directorSteps } = await import("@/lib/db/schema");
    const { eq } = await import("drizzle-orm");
    const noteId = addNote(id, { shotId: unit.shot.id, text: "Krit opens the bottle, not Mai" }).id;
    const lookId = addNote(id, { shotId: unit.shot.id, text: "Every bottle has its red cap on" }).id;
    const videosBefore = directorSnapshot(id)!.shots[0].videos.length;
    // two steps, so the mock director finds step 2 too hard for the video model
    editSceneScript(id, unit.shot.id, [{ id: shotId, actionSteps: [{ sec: 1.5, what: "Mai takes a bottle from the shelf" }, { sec: 1.5, what: "She pinches two bottles in one hand" }], characterIds: shot.characterIds }]);
    const stepsBefore = directorSnapshot(id)!.script!.shots.find((x) => x.id === shotId)!.actionSteps;
    fixScene(id, unit.shot.id, "Keep it simple for the hands");
    await waitIdle(id);
    let snap = directorSnapshot(id)!;
    expect(snap.run.status).toBe("completed");
    const fix = snap.run.config.sceneFixes![unit.shot.id];
    const clash = fix.issues.find((i) => i.kind === "contradiction")!;
    expect(clash.noteId).toBe(noteId);
    expect(clash.options).toHaveLength(1);
    expect(fix.lookNoteIds).toEqual([lookId]);
    // the script, the scenes and the takes are untouched until the reviewer picks
    expect(snap.script!.shots.find((x) => x.id === shotId)!.actionSteps).toEqual(stepsBefore);
    expect(snap.run.config.scriptEdits?.[shotId]?.by).toBe("reviewer");
    expect(snap.shots[0].videos.length).toBe(videosBefore);
    const call = getDb().select().from(directorSteps).where(eq(directorSteps.runId, id)).all().find((x) => x.key === `scenereview:${unit.shot.id}:1`)!;
    expect(call.status).toBe("success");
    expect(call.prompt).toContain("Krit opens the bottle, not Mai");
    expect(call.prompt).toContain("Keep it simple for the hands");
    expect(call.prompt).toContain("WHAT VIDEO MODELS GET WRONG");

    const hard = fix.issues.find((i) => i.kind === "hard");
    expect(hard).toBeTruthy(); // the mock shot has two steps: step 2 is "too hard"
    const choices: { issueId: string; pick: number | "mine" | "keep" }[] = [{ issueId: clash.id, pick: 0 }];
    if (hard) {
      expect(hard.options).toHaveLength(3);
      // the reviewer's own version, too hard: three simpler versions of it replace the options (a new round)
      fixOptions(id, unit.shot.id, hard.id, "She pinches both bottles in one hand");
      await waitIdle(id);
      let issue = directorSnapshot(id)!.run.config.sceneFixes![unit.shot.id].issues.find((i) => i.id === hard.id)!;
      expect(issue.mine).toMatchObject({ text: "She pinches both bottles in one hand", hard: true });
      expect(issue.rounds).toBe(2);
      expect(issue.options).toHaveLength(3);
      expect(issue.seen.length).toBe(3);
      // more options: new ones, never the ones already seen
      fixOptions(id, unit.shot.id, hard.id, "");
      await waitIdle(id);
      issue = directorSnapshot(id)!.run.config.sceneFixes![unit.shot.id].issues.find((i) => i.id === hard.id)!;
      expect(issue.rounds).toBe(3);
      expect(issue.options.every((o) => !issue.seen.includes(o.map((s) => `${s.sec} | ${s.what}`).join(" / ")))).toBe(true);
      // the reviewer's own version, doable: it becomes their choice
      fixOptions(id, unit.shot.id, hard.id, "She bumps the door shut with her hip");
      await waitIdle(id);
      issue = directorSnapshot(id)!.run.config.sceneFixes![unit.shot.id].issues.find((i) => i.id === hard.id)!;
      expect(issue.mine).toMatchObject({ hard: false, steps: [{ what: "She bumps the door shut with her hip" }] });
      choices.push({ issueId: hard.id, pick: "mine" });
    }

    // a step changed by hand since Fix scene looked at it: applying refuses
    const sh0 = directorSnapshot(id)!.script!.shots.find((x) => x.id === shotId)!;
    editSceneScript(id, unit.shot.id, [{ id: shotId, actionSteps: [{ sec: 1.5, what: "Something else entirely" }, ...sh0.actionSteps.slice(1)], characterIds: sh0.characterIds }]);
    expect(() => applySceneFix(id, unit.shot.id, choices, null)).toThrow(/changed since/);
    editSceneScript(id, unit.shot.id, [{ id: shotId, actionSteps: stepsBefore, characterIds: sh0.characterIds }]);

    // the choices go into the script; the note it covers is "scripted" (out of the take), the looks note goes in
    const res = applySceneFix(id, unit.shot.id, choices, "video");
    expect(res.scripted).toBe(1);
    await waitIdle(id);
    snap = directorSnapshot(id)!;
    expect(snap.run.status).toBe("completed");
    expect(snap.run.config.sceneFixes?.[unit.shot.id]).toBeUndefined();
    const newSteps = snap.script!.shots.find((x) => x.id === shotId)!.actionSteps;
    expect(newSteps[0].what).toContain("as the note asks");
    expect(newSteps.map((x) => x.what)).toEqual(["Mai takes a bottle from the shelf, as the note asks", "She bumps the door shut with her hip"]);
    expect(snap.run.config.scriptEdits![shotId]).toMatchObject({ by: "director", notesUsed: [noteId] });
    expect(snap.notes.find((n) => n.id === noteId)!.status).toBe("scripted");
    expect(snap.notes.find((n) => n.id === lookId)!.status).toBe("rerolled");
    const fixedTake = snap.shots[0].videos.filter((v) => v.reroll && v.status === "success").at(-1)!;
    expect(fixedTake.prompt).toContain("Every bottle has its red cap on");
    expect(fixedTake.prompt).not.toContain("Krit opens the bottle, not Mai");
    expect(fixedTake.prompt).toContain("as the note asks");
    expect(fixedTake.prompt).toContain("camera or phone screen overlay");
    // a re-roll costs what the scene's last take cost
    expect(snap.shots[0].rerollEstimate.video).toBeGreaterThan(0);
    // back to the original: the scripted note goes back into the take
    revertSceneScript(id, unit.shot.id);
    expect(directorSnapshot(id)!.notes.find((n) => n.id === noteId)!.status).toBe("open");
    // a proposal can be dropped
    fixScene(id, unit.shot.id, "");
    await waitIdle(id);
    expect(directorSnapshot(id)!.run.config.sceneFixes?.[unit.shot.id]).toBeTruthy();
    discardSceneFix(id, unit.shot.id);
    expect(directorSnapshot(id)!.run.config.sceneFixes?.[unit.shot.id]).toBeUndefined();
  });
});

describe("Director pipeline: the ad never runs longer than the brief", () => {
  it("scales an overlong script down, and the end card counts", async () => {
    const { adBudget, fitLengths } = await import("@/lib/director/script");
    expect(adBudget({ durationSec: 15 })).toEqual({ max: 15, min: 13 });
    expect(adBudget({ durationSec: 15, endCard: { enabled: true } })).toEqual({ max: 12.5, min: 10.5 });
    expect(fitLengths([4, 4, 4], 15)).toEqual([4, 4, 4]);
    expect(fitLengths([6, 6, 6], 12).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(12);
    const raw = mockScript({ durationSec: 12, range: { min: 4, max: 10 } });
    raw.shots.forEach((sh) => (sh.screenSec = 4));
    const s = normalizeScript(raw, { min: 4, max: 10 }, 12);
    expect(s.shots.reduce((a, x) => a + x.screenSec, 0)).toBeLessThanOrEqual(12);
  });

  it("the stitched ad is never longer than the brief, even when the editor asks for more", async () => {
    if (!findFfmpeg()) return;
    // the mock editor asks for 1.2x the plan; the hard limit must win
    const id = createDirectorRun({ briefId, vendors: { script: "anthropic", image: "openai", video: "gemini" }, runCapUsd: 50 }).runId;
    await waitIdle(id);
    const snap = directorSnapshot(id)!;
    expect(snap.run.status).toBe("completed");
    expect(snap.stitches.at(-1)!.output!.seconds).toBeLessThanOrEqual(snap.brief!.durationSec + 0.15);
  });
});

describe("Director pipeline: realism and specific direction", () => {
  it("the director gets realism rules and must write the acting the camera sees", async () => {
    const P = await import("@/lib/director/prompts");
    const brief = listBriefs()[0];
    const text = P.scriptPrompt(brief, "realistic", { min: 4, max: 10 }, { product: 0, characters: 0, locations: 0 });
    expect(text).toContain("REALISM");
    expect(text).toMatch(/always on clean surfaces/);
    expect(text).toContain("WRITE SHORT AND CONCRETE");
    expect(text).toMatch(/action, blocking, camera/);
    expect(text).not.toMatch(/actingTask|inFrame|productLook|cutBridge/);
  });

  it("the video check asks what a viewer sees: the people, every beat, the product, no glitches, the brief's never-rules", async () => {
    const { videoChecklist } = await import("@/lib/director/script");
    const s = normalizeScript(mockScript({ durationSec: 12, range: { min: 4, max: 10 } }), { min: 4, max: 10 });
    const sh = s.shots.find((x) => x.characterIds.length && x.actionSteps.length)!;
    const items = videoChecklist(s, sh, "realistic");
    const text = items.join("\n");
    expect(text).toMatch(/Maya looks like their reference image/);
    expect(text).toMatch(/nobody else in the action, nobody twice/);
    expect(items.filter((x) => x.startsWith("Happens on screen")).length).toBeGreaterThanOrEqual(1);
    expect(text).toMatch(/No glitches/);
    expect(text).toContain("Never shown: a bottle held by the neck");
    // no set trivia: the floor plan and the acting notes are not checked
    expect(text).not.toContain(s.locations[0].layout);
    expect(text).not.toMatch(/acting reads|floor plan/);
    for (const x of items) expect(x.split(/\s+/).length).toBeLessThanOrEqual(45);
  });
});

describe("Director pipeline: fewer beats, fully played", () => {
  it("flags rushed beats and beats that need more time than the ad has", async () => {
    const { timingIssues, enforceTiming } = await import("@/lib/director/script");
    const raw = mockScript({ durationSec: 12, range: { min: 4, max: 10 } });
    const s = normalizeScript(raw, { min: 4, max: 10 });
    s.shots.forEach((sh) => Object.assign(sh, { screenSec: 1.2, actionSec: 4.5 }));
    const issues = timingIssues(s, { max: 12, min: 10 });
    expect(issues.some((x) => /takes 4.5 s at natural speed/.test(x))).toBe(true);
    expect(issues.some((x) => /every storyboard beat stays/.test(x))).toBe(true);
    // last resort: natural times first, then the hard limit
    const fixed = enforceTiming(s, { min: 4, max: 10 }, { max: 12 });
    expect(fixed.shots.reduce((a, x) => a + x.screenSec, 0)).toBeLessThanOrEqual(12);
    expect(fixed.shots.every((x) => x.durationSec >= x.editIn + x.screenSec - 1e-9)).toBe(true);
    // the actions alone (4.5 s each) are longer than 12 s, so shots had to be cut below their action and are reported
    expect(fixed.squeezed.length).toBeGreaterThan(0);
  });

  it("asks for a margin over the action time, and flags an action whose timestamps run past what is shown", async () => {
    const { timingIssues, lastActionTime, actionNeed } = await import("@/lib/director/script");
    expect(actionNeed({ actionSec: 3, durationSec: 6 })).toBe(3.6);
    expect(lastActionTime("0-1.5 s: she walks in at 5 km/h; 2.0-4.5s: she bites")).toBe(4.5);
    expect(lastActionTime("she turns 90 degrees")).toBe(0);
    const s = normalizeScript(mockScript({ durationSec: 12, range: { min: 4, max: 10 } }), { min: 4, max: 10 });
    const sh = s.shots[0];
    // 3 s of action on 3 s of screen: no room for a slow video model
    Object.assign(sh, { actionSec: 3, screenSec: 3, editIn: 0, durationSec: 8, action: "0-1 s: she reaches; 1-6.5 s: she lifts the cup and drinks" });
    const issues = timingIssues(s, { max: 30, min: 0 });
    expect(issues.some((x) => x.startsWith(`${sh.id} is on screen 3 s`) && /3.6 s on screen/.test(x))).toBe(true);
    expect(issues.some((x) => x.includes(`runs to 6.5 s of its clip`))).toBe(true);
  });

  it("fits the limit by trimming the time above each action first, and squeezes nothing when that is enough", async () => {
    const { fitAboveFloors } = await import("@/lib/director/script");
    // 3 shots of 5 s with 3 s of action each, into 12 s: 3 s of slack is taken, no action is cut
    const r = fitAboveFloors([5, 5, 5], [3, 3, 3], 12);
    expect(r.squeezed).toEqual([]);
    expect(r.lens.every((l) => l >= 3 - 1e-9)).toBe(true);
    expect(r.lens.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(12 + 1e-9);
    // a shot with no slack keeps its whole length while another gives up its slack
    const r2 = fitAboveFloors([3, 7], [3, 3], 8);
    expect(r2.lens[0]).toBe(3);
    expect(r2.squeezed).toEqual([]);
    // actions alone over the cap: squeezed and reported
    expect(fitAboveFloors([4, 4], [4, 4], 6).squeezed).toEqual([0, 1]);
  });

  it("the closing product shot takes its 2 s out of the shots' budget", async () => {
    const { adBudget } = await import("@/lib/director/script");
    const P = await import("@/lib/director/prompts");
    expect(adBudget({ durationSec: 15, endCard: { enabled: true }, packshot: { path: "p.jpg", mime: "image/jpeg" } })).toEqual({ max: 10.5, min: 8.5 });
    const brief = { ...listBriefs()[0], durationSec: 15, endCard: { enabled: true, logo: null, text: "", logoOnly: false, background: "#ffffff" }, packshot: { path: "p.jpg", mime: "image/jpeg" } };
    const text = P.scriptPrompt(brief, "realistic", { min: 4, max: 10 }, { product: 0, characters: 0, locations: 0 });
    expect(text).toContain("CLOSING PRODUCT SHOT");
    expect(text).toMatch(/a 2 s closing product shot and a 2.5 s logo end card are added after your shots/);
  });

  it("a wrong product loses: between two failed takes the one whose product matches is kept", async () => {
    const { pickTake } = await import("@/lib/director/runner");
    const { PRODUCT_TAG } = await import("@/lib/director/script");
    const k = (productOk: boolean, others: number) => ({
      pass: false,
      items: [{ item: `${PRODUCT_TAG}matches`, ok: productOk, note: "" }, ...Array.from({ length: 4 }, (_, i) => ({ item: `x${i}`, ok: i < others, note: "" }))],
    });
    expect(pickTake(k(false, 4), k(true, 0))).toBe(2); // fewer items right, but the product is right
    expect(pickTake(k(true, 0), k(false, 4))).toBe(1);
    expect(pickTake(k(true, 1), k(true, 3))).toBe(2); // same product result: more items right
    expect(pickTake(k(true, 3), null)).toBe(1);
  });

  it("storyboard: a square grid per sheet, and each take gets its later set-ups and its neighbours", async () => {
    const P = await import("@/lib/director/prompts");
    const { storyboardIds } = await import("@/lib/director/runner");
    const { storyboardChecklist } = await import("@/lib/director/script");
    expect([1, 2, 4, 5, 8, 9].map((n) => P.boardGrid(n).rows)).toEqual([1, 2, 2, 3, 3, 3]);
    const s = normalizeScript(mockScript({ durationSec: 12, range: { min: 4, max: 10 } }), { min: 4, max: 10 });
    const ids = s.shots.map((x) => x.id);
    const sheet = P.storyboardSheetPrompt(s, s.shots, 1, "16:9", s.shots.length);
    expect(sheet).toMatch(/grey marker and pencil sketch/);
    expect(sheet).toContain(`Panel 1 (${ids[0]}`);
    expect(storyboardChecklist(s, s.shots, P.boardGrid(s.shots.length), 1)[0]).toMatch(/^Exactly [123] rows x [123] columns/);
    // a single shot in the middle: the shot before and the shot after
    const mid = s.shots[1];
    expect(storyboardIds(s, mid)).toEqual([{ id: ids[0], role: "previous" }, ...(ids[2] ? [{ id: ids[2], role: "next" }] : [])]);
    // a scene of the first two shots: its later set-up and the next shot
    const scene = { ...s.shots[0], shotIds: ids.slice(0, 2) } as any;
    expect(storyboardIds(s, scene)).toEqual([{ id: ids[1], role: "later" }, ...(ids[2] ? [{ id: ids[2], role: "next" }] : [])]);
  });

  it("product checklist items are tagged so the pick can find them", async () => {
    const { videoChecklist, isProductItem } = await import("@/lib/director/script");
    const s = normalizeScript(mockScript({ durationSec: 12, range: { min: 4, max: 10 } }), { min: 4, max: 10 });
    const sh = s.shots.find((x) => x.productVisible)!;
    expect(videoChecklist(s, sh, "realistic").some(isProductItem)).toBe(true);
  });

  it("the editor may keep several pieces of a take; they are cleaned and fit the limit", async () => {
    const { cleanSegments } = await import("@/lib/director/runner");
    const e = cleanSegments([{ editIn: 6, screenSec: 3 }, { editIn: 0.5, screenSec: 4 }, { editIn: 3, screenSec: 9 }], 10, 7, "r");
    expect(e.segments.map((x) => x.editIn)).toEqual([0.5, 3, 6]);
    expect(e.segments[0].screenSec).toBeLessThanOrEqual(2.5); // no overlap with the next piece
    expect(e.screenSec).toBeLessThanOrEqual(7);
  });

  it("a draft that breaks the timing goes back to the director once, and the final script is stored", async () => {
    const id = createDirectorRun({ briefId, vendors: { script: "anthropic", image: "openai", video: "gemini" }, runCapUsd: 50 }).runId;
    await waitIdle(id);
    const snap = directorSnapshot(id)!;
    expect(snap.run.status).toBe("completed");
    const keys = snap.steps.map((x) => x.key);
    expect(keys).toContain("script:draft");
    expect(keys).toContain("script");
    const t = (snap.script as any).timing;
    if (t.draftIssues.length) expect(keys).toContain("script:revise");
    const screen = snap.script!.shots.reduce((a, x) => a + x.screenSec, 0);
    expect(screen).toBeLessThanOrEqual(snap.brief!.durationSec + 1e-9);
    for (const sh of snap.script!.shots) expect(sh.screenSec).toBeGreaterThanOrEqual(Math.min(sh.actionSec, 10) * (screen < snap.brief!.durationSec - 0.5 ? 1 : 0) - 1e-9);
  });
});

describe("Director pipeline: every action timed (2026-12-08)", () => {
  it("a hand-over needs 2 s, any action 1 s; a nod or a body part is not a hand-over", async () => {
    const { stepFloor } = await import("@/lib/director/script");
    for (const t of ["she hands him the bottle", "hands it over", "holds the bottle out to him with her right hand", "holds out the bottle to him", "passes the can to Lek", "gives the bottle to the rider", "he takes it from her"])
      expect(stepFloor(t), t).toBe(2);
    for (const t of ["her right hand reaches onto the third shelf", "she gives her a small nod of thanks", "both hands on the lid", "she pulls the fridge door open"])
      expect(stepFloor(t), t).toBe(1);
  });

  it("the code adds up the steps, raised to their floors, instead of trusting the director's actionSec", () => {
    const raw = directorMockScript({ durationSec: 12, range: { min: 4, max: 10 } }) as any;
    raw.shots[0].actionSec = 2;
    raw.shots[0].actionSteps = ["0.4 | she looks up", "0.8 | she holds the bottle out to him", "1.5 | he grins", "nonsense without a time"];
    const warnings: string[] = [];
    const s = normalizeScript(raw, { min: 4, max: 10 }, undefined, warnings);
    expect(s.shots[0].actionSteps.map((x) => x.sec)).toEqual([1, 2, 1.5]);
    expect(s.shots[0].actionSec).toBe(4.5);
    expect(warnings.some((w) => w.includes("actionSteps"))).toBe(true);
    // a director that times more generously than its steps keeps its own (larger) number
    raw.shots[0].actionSec = 6;
    expect(normalizeScript(raw, { min: 4, max: 10 }).shots[0].actionSec).toBe(6);
  });

  it("a shot without steps is sent back to the director", async () => {
    const { timingIssues } = await import("@/lib/director/script");
    const s = normalizeScript(mockScript({ durationSec: 12, range: { min: 4, max: 10 } }), { min: 4, max: 10 });
    s.shots[0].actionSteps = [];
    expect(timingIssues(s, { max: 12, min: 10 }).some((x) => x.startsWith(`${s.shots[0].id} has no actionSteps`))).toBe(true);
  });

  it("a story that needs more time than the ad is an overrun, named by shot and storyboard beat", async () => {
    const { storyOverrun, overrunMessage } = await import("@/lib/director/script");
    const s = normalizeScript(mockScript({ durationSec: 12, range: { min: 4, max: 10 } }), { min: 4, max: 10 });
    expect(storyOverrun(s, { max: 12 })).toBeNull();
    s.shots[0].actionSec = 9;
    s.shots[0].storyboardBeatIds = ["b1"];
    const o = storyOverrun(s, { max: 12 })!;
    expect(o.need).toBeGreaterThan(13);
    expect(o.shots[0].id).toBe(s.shots[0].id);
    const msg = overrunMessage(o, [{ id: "b1", text: "She hands the rider her bottle" }]);
    expect(msg).toMatch(/^Stopped before any images or video were made/);
    expect(msg).toContain('b1: "She hands the rider her bottle"');
    expect(msg).toContain("Resume");
  });

  it("the steps are grouped into beats of at least 1.5 s on the take's clock, and the director's own timestamps are dropped", async () => {
    const { beatWindows, stripTimestamps, MIN_BEAT_SEC } = await import("@/lib/director/script");
    const steps = [
      { sec: 0.5, what: "she looks right" },
      { sec: 0.5, what: "she sees the rider" },
      { sec: 2, what: "she holds the bottle out to him" },
      { sec: 1, what: "he grins" },
    ];
    const b = beatWindows({ actionSteps: steps }, { start: 4, end: 10 });
    expect(b[0].start).toBe(4);
    expect(b.at(-1)!.end).toBe(10);
    for (const x of b) expect(x.end - x.start).toBeGreaterThanOrEqual(MIN_BEAT_SEC - 1e-9);
    expect(b.map((x) => x.what).join(" ")).toContain("she looks right; then she sees the rider");
    expect(beatWindows({ actionSteps: [] }, { start: 0, end: 5 })).toEqual([]);
    expect(stripTimestamps("0.0-0.4 s: the soi lies still. 0.4-1.0 s: Mai steps in at 2 km/h")).toBe("the soi lies still. Mai steps in at 2 km/h");
  });

  it("the take prompt gives the video model the grouped beats, not the director's sub-second timestamps", async () => {
    const { takePrompt } = await import("@/lib/director/assemble");
    const s = normalizeScript(mockScript({ durationSec: 12, range: { min: 4, max: 10 } }), { min: 4, max: 10 });
    const sh = { ...s.shots[0], screenSec: 2, action: "0.0-0.4 s: she reaches. 0.4-0.8 s: she grips.", actionSteps: [{ sec: 1, what: "she reaches" }, { sec: 1, what: "she grips the bottle" }] };
    const text = takePrompt({ script: s, shots: [sh], durationSec: 5, aspectRatio: "16:9", style: "realistic" });
    expect(text).toContain("she reaches; then she grips the bottle");
    expect(text).not.toContain("0.0-0.4 s");
  });

  it("a mock run whose story cannot fit stops after the script, before any image or video, and Resume goes ahead", async () => {
    const b = createBrief({ name: "Too long", product: "[[mockslow:script]] Glow serum", audience: "adults", tone: "calm", durationSec: 8, aspectRatio: "16:9", brandNotes: "" });
    const id = createDirectorRun({ briefId: b.id, vendors: { script: "anthropic", image: "openai", video: "gemini" }, runCapUsd: 50 }).runId;
    await waitIdle(id);
    let snap = directorSnapshot(id)!;
    expect(snap.run.status).toBe("failed");
    expect(snap.run.error).toMatch(/^Stopped before any images or video were made/);
    expect(snap.steps.some((x) => x.step === "reference" || x.step === "keyframe" || x.step === "video")).toBe(false);
    expect((snap.script as any).timing.overrun.need).toBeGreaterThan(8);
    resumeDirector(id);
    await waitIdle(id);
    snap = directorSnapshot(id)!;
    expect(snap.run.status).toBe("completed");
  });

  it("a failed video take is NOT re-made automatically: it is kept and flagged for the human review (images still retry once)", async () => {
    const b = createBrief({ name: "No video retry", product: "[[mockfail:check]] Glow serum", audience: "adults", tone: "calm", durationSec: 8, aspectRatio: "16:9", brandNotes: "" });
    const id = createDirectorRun({ briefId: b.id, vendors: { script: "anthropic", image: "openai", video: "gemini" } }).runId;
    await waitIdle(id);
    const snap = directorSnapshot(id)!;
    expect(snap.run.status).toBe("completed");
    const keys = snap.steps.map((x) => x.key);
    expect(keys.some((k) => /^video:.*:a2:/.test(k))).toBe(false);
    expect(keys.some((k) => /:image:2$/.test(k))).toBe(true);
    const choices = snap.shots.map((x) => x.currentClip as any).filter(Boolean);
    expect(choices.length).toBeGreaterThan(0);
    for (const c of choices.filter((c) => !c.passed)) {
      expect(c.flagged).toBe(true);
      expect(c.reason).toMatch(/no automatic re-take/);
    }
    expect(choices.some((c) => !c.passed)).toBe(true);
  });

  it("retryVideo: true still re-makes a failed take once", async () => {
    const b = createBrief({ name: "Video retry on", product: "[[mockfail:check]] Glow serum", audience: "adults", tone: "calm", durationSec: 8, aspectRatio: "16:9", brandNotes: "" });
    const id = createDirectorRun({ briefId: b.id, vendors: { script: "anthropic", image: "openai", video: "gemini" }, retryVideo: true }).runId;
    await waitIdle(id);
    const snap = directorSnapshot(id)!;
    expect(snap.run.status).toBe("completed");
    expect(snap.steps.some((x) => /^video:.*:a2:/.test(x.key))).toBe(true);
  });

  it("the planning calls think at high effort, and Claude is sent output_config.effort", async () => {
    const { PLANNING_EFFORT } = await import("@/lib/director/runner");
    expect(PLANNING_EFFORT).toBe("high");
    const { AnthropicAdapter } = await import("@/lib/providers/anthropic");
    const a = new AnthropicAdapter({ mockResolver: () => false }) as any;
    let body: any = null;
    a.client = () => ({ messages: { stream: (b: any) => ((body = b), { finalMessage: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: "{}" }], usage: { input_tokens: 1, output_tokens: 1 } }) }) } });
    await a.rawStructured({ system: "s", prompt: "p", schemaName: "x", effort: "high" }, { type: "object", properties: {} }, "claude-opus-5-5");
    expect(body.output_config.effort).toBe("high");
    await a.rawStructured({ system: "s", prompt: "p", schemaName: "x" }, { type: "object", properties: {} }, "claude-opus-5-5");
    expect(body.output_config.effort).toBeUndefined();
  });
});

describe("Director pipeline: one colour grade, real casting, film grammar", () => {
  it("the director chooses a grade and is told about casting realism and film grammar", async () => {
    const P = await import("@/lib/director/prompts");
    const text = P.scriptPrompt(listBriefs()[0], "realistic", { min: 4, max: 10 }, { product: 0, characters: 0, locations: 0 });
    expect(text).toContain("COLOUR GRADE");
    expect(text).toContain("CASTING");
    expect(text).toContain("180-degree rule");
  });

  it("stitching applies the grade to every take", async () => {
    if (!findFfmpeg()) return;
    const { saveMedia } = await import("@/lib/media");
    const { stitchWithCuts, GRADE_FILTER } = await import("@/lib/director/stitch");
    expect(Object.keys(GRADE_FILTER)).toEqual(["neutral", "warm", "cool", "punchy", "soft"]);
    const clip = saveMedia(fs.readFileSync(path.resolve("assets/placeholder-openai.mp4")), "video/mp4");
    for (const g of ["warm", "cool", "punchy", "soft"] as const) {
      const st = await stitchWithCuts([{ name: clip, cutToNext: "none", trimIn: 0, trimSec: 1 }], "16:9", g);
      expect(st?.name).toBeTruthy();
    }
  });
});

describe("Director pipeline: floor plan, blocking and storyboard", () => {
  it("the director must plan the set, and every check verifies it", async () => {
    const P = await import("@/lib/director/prompts");
    const { locationChecklist, spotChecklist } = await import("@/lib/director/script");
    const text = P.scriptPrompt(listBriefs()[0], "realistic", { min: 4, max: 10 }, { product: 0, characters: 0, locations: 0 });
    expect(text).toContain("SET, BLOCKING AND CONTINUITY");
    expect(text).toMatch(/layout, lighting/);
    const raw = mockScript({ durationSec: 12, range: { min: 4, max: 10 } });
    const s = normalizeScript(raw, { min: 4, max: 10 });
    // the image checks are one short fact per item: the whole floor plan is never one item
    const loc = locationChecklist(s, s.locations[0].id, "realistic");
    expect(loc).toContain("the long oak counter is visible");
    expect(loc.join("\n")).not.toContain(s.locations[0].layout);
    for (const x of [...loc, ...spotChecklist(s, s.locations[0].id, "counter", "realistic")]) expect(x.split(/\s+/).length).toBeLessThanOrEqual(40);
  });

  it("a scene take gets its other set-ups' keyframes as storyboard references", async () => {
    const { videoLadder } = await import("@/lib/director/runner");
    const img = (label: string) => ({ bytes: Buffer.from(""), mime: "image/png", label });
    const l = videoLadder(img("kf"), [img("person")], [img("product")], [img("storyboard s2")]);
    expect(l[0].references.map((r) => r.label)).toEqual(["kf", "product", "person", "storyboard s2"]);
    expect(l[0].label).toContain("guide");
  });
});

// ------------------------------------------------------------------ the video prompt in the user's 7-part frame (2026-12-08)

import { REFERENCES_SLOT, fillReferences, takePrompt } from "@/lib/director/assemble";
import { omniInput } from "@/lib/providers/gemini";
import { snapFov } from "@/lib/director/schemas";

/** The croissant ad's storyboard, as the client wrote it, split into the four beats the director must keep. */
const CROISSANT_BEATS = [
  { id: "b1", text: "A boy and a girl run into a small 7-Eleven looking for bakery." },
  { id: "b2", text: "They see only one chocolate croissant left and rush to steal it." },
  { id: "b3", text: "Only the girl gets it, but an employee arrives with a freshly baked new batch." },
  { id: "b4", text: "The boy goes toward the new batch and both enjoy the croissant in front of the store." },
];
const STORYBOARD = CROISSANT_BEATS.map((b) => b.text).join("\n");

function sampleScript() {
  const raw = mockScript({ durationSec: 12, range: { min: 4, max: 10 }, storyboard: STORYBOARD });
  return normalizeScript(raw, { min: 4, max: 10 });
}
const img = (label: string) => ({ bytes: Buffer.from(""), mime: "image/png", label });
const words = (t: string) => t.split(/\s+/).filter(Boolean).length;

describe("Director pipeline: the video prompt is the user's 7-part frame", () => {
  it("has the seven sections in order, stays short, and leaves out the floor plan and acting notes", () => {
    const s = sampleScript();
    const shots = s.shots.slice(0, 2);
    const text = takePrompt({ script: s, shots, durationSec: 8, aspectRatio: "16:9", style: "realistic" });
    const order = ["OVERALL", REFERENCES_SLOT, "STYLE", "CAMERA", "BREAKDOWN", "AUDIO", "AVOID"].map((h) => text.indexOf(h));
    expect(order.every((x) => x >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text).toMatch(/16:9, 8 s, one continuous take/);
    expect(text).toMatch(/No subtitles.*no voice-over, no dialogue, no music/);
    expect(text).not.toContain(s.locations[0].layout);
    expect(text).not.toMatch(/ACTING TASK|POSITIVE LOCKS|LOCATION MAP|CRAFT/);
    const filled = fillReferences(text, "gemini", [img("the person: Maya"), img("the location: sunlit apartment kitchen")], s, shots);
    expect(words(filled)).toBeLessThanOrEqual(500);
  });

  it("the breakdown gives each shot its seconds, storyboard beat, framing and timed beats, with the people tagged by their image", () => {
    const s = sampleScript();
    const shots = s.shots.slice(0, 2);
    const text = takePrompt({ script: s, shots, durationSec: 8, aspectRatio: "16:9", style: "realistic" });
    const beat = shots[0].storyboardBeatIds[0];
    expect(text).toMatch(new RegExp(`^0-[\\d.]+ s · shot ${shots[0].id} · beat ${beat}[^\\n]* · ${shots[0].camera.framing}`, "m"));
    expect(text).toMatch(/^- [\d.]+-[\d.]+ s: she reaches out/m);
    // Maya's image is the second one sent: her first mention in each line carries its tag
    const filled = fillReferences(text, "gemini", [img("the product: Glow"), img("the person: Maya"), img("the location, close view: the long oak counter")], s, shots);
    expect(filled).toMatch(/^<IMAGE_REF_1> = Maya \(hero\)$/m);
    expect(filled).toMatch(/^<IMAGE_REF_0> = the product, Glow$/m);
    expect(filled).toMatch(/^<IMAGE_REF_2> = the set, close view: the long oak counter$/m);
    expect(filled).toMatch(/Maya \(<IMAGE_REF_1>\)/);
    expect(filled).toMatch(/These images override your own ideas/);
    expect(filled).not.toMatch(/\[\[/);
  });

  it("Seedance gets plain image numbers, and a person with no image is described in words", () => {
    const s = sampleScript();
    const shots = s.shots.slice(0, 1);
    const text = takePrompt({ script: s, shots, durationSec: 6, aspectRatio: "9:16", style: "realistic" });
    const filled = fillReferences(text, "bytedance", [img("the location: sunlit apartment kitchen")], s, shots, { c1: { keyFeatures: ["short curly black hair", "cream knit sweater"] } });
    expect(filled).toMatch(/^\[Image 1\] = the set, wide view: sunlit apartment kitchen$/m);
    expect(filled).toMatch(/^Maya \(no image\): short curly black hair, cream knit sweater$/m);
    expect(filled).not.toMatch(/IMAGE_REF|\[\[/);
  });

  it("audio puts the shot's sounds on the take clock; avoid lists the brief's never-rules; a slow-motion shot is not told to avoid slow motion", () => {
    const s = sampleScript();
    const shots = s.shots.slice(0, 2).map((x) => ({ ...x, screenSec: 3 }));
    shots[1].foley = [{ atSec: 1.2, sound: "crisp snap of the chocolate shell" }];
    const text = takePrompt({ script: s, shots, durationSec: 8, aspectRatio: "16:9", style: "realistic" });
    expect(text).toContain("- at 4.2 s: crisp snap of the chocolate shell");
    expect(text).toMatch(/AVOID\n.*a bottle held by the neck/);
    expect(text).toMatch(/AVOID\n.*slow motion/);
    shots[0].action = "slow-motion pour into the mug";
    expect(takePrompt({ script: s, shots, durationSec: 8, aspectRatio: "16:9", style: "realistic" })).not.toMatch(/AVOID\n.*slow motion/);
  });

  it("the camera line comes from the brief's camera direction, one sentence", () => {
    const s = sampleScript();
    const text = takePrompt({ script: s, shots: s.shots.slice(0, 1), durationSec: 6, aspectRatio: "16:9", style: "realistic", cameraNote: "ARRI Alexa 35 with Cooke S4 primes, handheld. Then a lot more detail nobody needs." });
    expect(text).toMatch(/CAMERA\nARRI Alexa 35 with Cooke S4 primes, handheld\.\n/);
  });

  it("Omni adds no image list of its own when the prompt has one", () => {
    const withList = omniInput({ prompt: "P", aspectRatio: "16:9", durationSec: 6, references: [img("the person: Maya")], refsInPrompt: true }) as any[];
    const without = omniInput({ prompt: "P", aspectRatio: "16:9", durationSec: 6, references: [img("the person: Maya")] }) as any[];
    const textOf = (x: any[]) => JSON.stringify(x.filter((p) => p.type === "text"));
    expect(textOf(withList)).not.toMatch(/must look exactly like/);
    expect(textOf(without)).toMatch(/must look exactly like/);
  });

  it("an old script without the new fields still parses, normalises and makes a take prompt", () => {
    const raw: any = JSON.parse(JSON.stringify(mockScript({ durationSec: 12, range: { min: 4, max: 10 } })));
    delete raw.storyboardBeats;
    delete raw.avoid;
    for (const sh of raw.shots) {
      for (const k of ["storyboardBeatIds", "foley", "actionSteps", "spotId"]) delete sh[k];
      sh.camera.lens = "35mm";
    }
    const parsed = directorScriptSchema.parse(raw);
    expect(parsed.storyboardBeats).toEqual([]);
    expect(parsed.avoid).toEqual([]);
    expect(parsed.shots[0]).toMatchObject({ storyboardBeatIds: [], inFrame: "", productLook: "", cutBridge: "", actingTask: [], performance: "", foley: [] });
    expect(parsed.shots[0].camera.lens).toBe("63° FOV");
    // a stored script is read from the database as plain JSON, with no defaults applied
    const stored: any = JSON.parse(JSON.stringify(raw));
    expect(() => fillReferences(takePrompt({ script: stored, shots: stored.shots.slice(0, 2), durationSec: 8, aspectRatio: "16:9", style: "realistic" }), "gemini", [], stored, stored.shots.slice(0, 2))).not.toThrow();
    expect(() => normalizeScript(stored, { min: 4, max: 10 })).not.toThrow();
  });

  it("normalizeScript snaps the lens to the field-of-view steps and drops unknown beat ids", () => {
    expect(snapFov("35mm")).toBe("63° FOV");
    expect(snapFov("50mm")).toBe("47° FOV");
    expect(snapFov("85mm")).toBe("29° FOV");
    expect(snapFov("24 mm")).toBe("84° FOV");
    expect(snapFov("23°")).toBe("18° FOV");
    expect(snapFov("gibberish")).toBe("47° FOV");
    const s = sampleScript();
    Object.assign(s.shots[0].camera, { lens: "100mm macro" });
    Object.assign(s.shots[1].camera, { lens: "21°" });
    s.shots[0].storyboardBeatIds = ["b1", "ghost", "b1"];
    const n = normalizeScript(s, { min: 4, max: 10 });
    expect(n.shots[0].camera.lens).toBe("29° FOV");
    expect(n.shots[1].camera.lens).toBe("18° FOV");
    expect(n.shots[0].storyboardBeatIds).toEqual(["b1"]);
  });
});

describe("Director pipeline: storyboard coverage", () => {
  it("flags a script that is missing a storyboard beat, an unknown beat id, and an unsplit storyboard", async () => {
    const { coverageIssues } = await import("@/lib/director/script");
    const s = sampleScript();
    s.storyboardBeats = CROISSANT_BEATS;
    s.shots.forEach((sh, i) => (sh.storyboardBeatIds = [CROISSANT_BEATS[Math.min(3, i)].id]));
    expect(coverageIssues(s, STORYBOARD)).toEqual([]);
    // the discovery beat is dropped
    const missing = { ...s, shots: s.shots.map((sh) => ({ ...sh, storyboardBeatIds: sh.storyboardBeatIds.filter((id) => id !== "b3") })) };
    const issues = coverageIssues(missing, STORYBOARD);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/beat b3 is not in any shot/);
    expect(issues[0]).toContain("an employee arrives with a freshly baked new batch");
    s.shots[0].storyboardBeatIds.push("b9");
    expect(coverageIssues(s, STORYBOARD).join(" ")).toMatch(/beat id b9/);
    expect(coverageIssues({ ...s, storyboardBeats: [] }, STORYBOARD).join(" ")).toMatch(/storyboardBeats is empty/);
    expect(coverageIssues({ ...s, storyboardBeats: [] }, "")).toEqual(expect.not.arrayContaining([expect.stringMatching(/empty/)]));
  });

  it("the director prompt asks for the beats, the new fields and a continuous camera path", async () => {
    const P = await import("@/lib/director/prompts");
    const text = P.scriptPrompt(listBriefs()[0], "realistic", { min: 4, max: 10 }, { product: 0, characters: 0, locations: 0 });
    expect(text).toContain("STORYBOARD FIDELITY");
    expect(text).toContain("storyboardBeats");
    expect(text).toMatch(/Merge only beats the client did not write/);
    expect(text).toMatch(/one continuous camera path with no cuts/);
    expect(text).toContain("foley");
    expect(text).toMatch(/8, 12, 18, 29, 47, 63, 84, 107/);
    expect(text).not.toMatch(/DROP or MERGE/);
    expect(text).not.toMatch(/exactly ONE camera movement/);
    const revise = P.revisePrompt("p", {}, ["Storyboard beat b3 is not in any shot"]);
    expect(revise).toContain("Storyboard beat b3 is not in any shot");
    expect(revise).toMatch(/missing storyboard beat/);
  });

  it("golden: the croissant storyboard (4 beats) survives a full mock run into the script and the clip prompts", async () => {
    const b = createBrief({
      name: "Croissant golden",
      product: "Chocolate Croissant",
      audience: "teens",
      tone: "sweet",
      durationSec: 12,
      aspectRatio: "16:9",
      brandNotes: "",
      direction: { story: "", hero: "a boy and a girl, 15-20", setting: "a 7-Eleven in Thailand at 11 AM", storyboard: STORYBOARD, lighting: "", camera: "" },
    });
    for (const video of ["gemini", "bytedance"] as const) {
      const id = createDirectorRun({ briefId: b.id, vendors: { script: "anthropic", image: "openai", video }, runCapUsd: 50 }).runId;
      await waitIdle(id);
      const snap = directorSnapshot(id)!;
      expect(snap.run.status).toBe("completed");
      const { coverageIssues } = await import("@/lib/director/script");
      expect(snap.script!.storyboardBeats).toHaveLength(4);
      expect(coverageIssues(snap.script!, STORYBOARD)).toEqual([]);
      const { getDb } = await import("@/lib/db/client");
      const { directorSteps } = await import("@/lib/db/schema");
      const { eq } = await import("drizzle-orm");
      const prompts = getDb().select().from(directorSteps).where(eq(directorSteps.runId, id)).all().filter((x) => x.step === "video").map((x) => x.prompt ?? "");
      expect(prompts.length).toBeGreaterThan(0);
      for (const p of prompts) {
        for (const h of ["OVERALL", "REFERENCES", "STYLE", "CAMERA", "BREAKDOWN", "AUDIO", "AVOID"]) expect(p).toMatch(new RegExp(`^${h}$`, "m"));
        expect(p).not.toContain(snap.script!.locations[0].layout);
        expect(p).not.toMatch(/cut to|\[\[/i);
        expect(p.split(/\s+/).length).toBeLessThanOrEqual(500);
      }
      // every storyboard beat is named in the breakdown of some take
      for (const beat of snap.script!.storyboardBeats) expect(prompts.some((p) => new RegExp(`· beat [^·]*\\b${beat.id}\\b`).test(p))).toBe(true);
    }
  });
});

// ------------------------------------------------------------------ the schema sent to Claude must stay small

import { claudeSchema } from "@/lib/providers/anthropic";
import { toJsonSchema } from "@/lib/providers/base";
import { directorPlanWireSchema, directorShotsWireSchema } from "@/lib/director/schemas";
import { parseActing, parseBeat, parseFoley, scriptToWire, snapTo } from "@/lib/director/script";

describe("Director pipeline: the schema sent to Claude", () => {
  const sent = (schema: Parameters<typeof toJsonSchema>[0]) => claudeSchema(toJsonSchema(schema)) as any;
  const plan = sent(directorPlanWireSchema);
  const shots = sent(directorShotsWireSchema);
  const shotProps = shots.properties.shots.items.properties;

  it("has no \"default\" anywhere, and plain strings (no enum) for grade, beat, cutToNext and lens", () => {
    const text = JSON.stringify([plan, shots]);
    expect(text).not.toContain('"default"');
    expect(plan.properties.grade).toEqual({ type: "string" });
    expect(shotProps.beat).toEqual({ type: "string" });
    expect(shotProps.cutToNext).toEqual({ type: "string" });
    expect(shotProps.camera.properties.lens).toEqual({ type: "string" });
    // no enum at all in what Claude gets
    expect(text).not.toContain('"enum"');
  });

  it("sends nested object lists as string lists", () => {
    expect(plan.properties.storyboardBeats).toEqual({ type: "array", items: { type: "string" } });
    expect(shotProps.actingTask).toBeUndefined();
    expect(plan.properties.avoid).toEqual({ type: "array", items: { type: "string" } });
    expect(shotProps.foley).toEqual({ type: "array", items: { type: "string" } });
  });

  it("stays well under the size Claude refused (a whole-script schema of about 3,300 characters; the limit is near 3,100)", () => {
    expect(JSON.stringify(plan).length).toBeLessThan(2500);
    expect(JSON.stringify(shots).length).toBeLessThan(2500);
  });

  it("foley and beats written as strings parse back to the same objects", () => {
    const s = mockScript({ durationSec: 12, range: { min: 4, max: 10 }, storyboard: STORYBOARD });
    const withTasks = { ...s, shots: s.shots.map((sh, i) => ({ ...sh, foley: i === 0 ? [{ atSec: 2.1, sound: "crisp snap of the chocolate shell, then flaky crackle" }] : sh.foley })) };
    expect(withTasks.storyboardBeats.length).toBe(4);
    const warnings: string[] = [];
    const back = fromWire(scriptToWire(withTasks) as never, warnings);
    expect(back.storyboardBeats).toEqual(withTasks.storyboardBeats);
    expect(back.shots.map((x) => x.foley)).toEqual(withTasks.shots.map((x) => x.foley));
    expect(warnings).toEqual([]);
    // and the wire form really is strings
    expect(typeof scriptToWire(withTasks).shots[0].foley[0]).toBe("string");
  });

  it("the parsers trim, keep a \"|\" inside the tactic, and skip malformed entries with a warning", () => {
    expect(parseBeat("  b2 |  They see one croissant left ")).toEqual({ id: "b2", text: "They see one croissant left" });
    expect(parseBeat("no separator")).toBeNull();
    expect(parseBeat("two words | text")).toBeNull();
    expect(parseActing(" c1 | d | m | g | o | looks at the pack | then at him ")).toEqual({ characterId: "c1", direction: "d", motive: "m", goal: "g", obstacle: "o", tactic: "looks at the pack | then at him" });
    expect(parseActing("c1 | d | m | g")).toBeNull();
    expect(parseActing("c1 | d | m | g | o | ")).toBeNull();
    expect(parseFoley("2.1 | snap")).toEqual({ atSec: 2.1, sound: "snap" });
    expect(parseFoley("2.1 s | snap")).toEqual({ atSec: 2.1, sound: "snap" });
    expect(parseFoley("soon | snap")).toBeNull();
    expect(parseFoley("3 |")).toBeNull();

    const s = mockScript({ durationSec: 12, range: { min: 4, max: 10 } });
    const wire: any = JSON.parse(JSON.stringify(scriptToWire(s)));
    wire.shots[0].actingTask = ["c1 | only | three | parts", "c1 | d | m | g | o | t"];
    wire.shots[0].foley = ["when? | boom", "1 | ok"];
    wire.storyboardBeats = ["b1 | fine", "broken"];
    const warnings: string[] = [];
    const out = normalizeScript(wire, { min: 4, max: 10 }, undefined, warnings);
    expect(out.shots[0].foley).toEqual([{ atSec: 1, sound: "ok" }]);
    expect(out.shots[0].actingTask).toHaveLength(1);
    expect(out.storyboardBeats).toEqual([{ id: "b1", text: "fine" }]);
    expect(warnings).toHaveLength(3);
    expect(warnings.join("\n")).toMatch(/skipped shots\[0\]\.actingTask\[0\]/);
    expect(warnings.join("\n")).toMatch(/skipped shots\[0\]\.foley\[0\]/);
    expect(warnings.join("\n")).toMatch(/skipped storyboardBeats\[1\]/);
  });

  it("snaps grade, beat, cutToNext and lens to the nearest allowed value, and the zod enums validate the result", () => {
    expect(snapTo("Warm tones", ["neutral", "warm", "cool", "punchy", "soft"] as const, "neutral")).toBe("warm");
    expect(snapTo("totally new", ["neutral", "warm"] as const, "neutral")).toBe("neutral");
    const s = mockScript({ durationSec: 12, range: { min: 4, max: 10 } });
    const wire: any = JSON.parse(JSON.stringify(scriptToWire(s)));
    wire.grade = "Cool, desaturated";
    Object.assign(wire.shots[0], { beat: "Build-up", cutToNext: "cut on action" });
    wire.shots[0].camera.lens = "85mm";
    wire.shots[1].cutToNext = "fade to black";
    const out = directorScriptSchema.parse(normalizeScript(wire, { min: 4, max: 10 }));
    expect(out.grade).toBe("cool");
    expect(out.shots[0]).toMatchObject({ beat: "build", cutToNext: "cut_on_action" });
    expect(out.shots[0].camera.lens).toBe("29° FOV");
    expect(out.shots[1].cutToNext).toBe("hard_cut");
  });

  it("the plan and shots prompts each ask for their half; the shots prompt carries the plan", async () => {
    const P = await import("@/lib/director/prompts");
    const brief = listBriefs()[0];
    const a = { product: 0, characters: 0, locations: 0 };
    const planText = P.scriptPrompt(brief, "realistic", { min: 4, max: 10 }, a, "plan");
    const shotsText = P.scriptPrompt(brief, "realistic", { min: 4, max: 10 }, a, "shots", { title: "THE-PLAN-MARKER" });
    expect(planText).toMatch(/STEP 1 OF 2/);
    expect(planText).toMatch(/Return JSON with: title, logline/);
    expect(planText).not.toMatch(/Return JSON with:.*shots \[/);
    expect(shotsText).toMatch(/STEP 2 OF 2/);
    expect(shotsText).toContain("THE-PLAN-MARKER");
    expect(shotsText).toMatch(/Return JSON with: shots \[/);
    expect(shotsText).toContain('"atSec | sound"');
    expect(shotsText).not.toContain("actingTask");
    expect(planText).toContain('avoid ["short thing the video must never show"');
  });
});

// ------------------------------------------------------------------ every person referenced, a view per spot (2026-12-08)

import { parseSpot, scenesOf, MAX_SHOTS_PER_TAKE } from "@/lib/director/script";
import { scriptPrompt as scriptPromptForCast } from "@/lib/director/prompts";

describe("Director pipeline: whole cast and spot views (Coke run 74671375)", () => {
  const person = (i: number) => ({ id: `c${i}`, name: `Person ${i}`, role: "supporting", appearance: "late 20s", wardrobe: "white tee", keyFeatures: ["white tee"] });

  it("keeps every character (no cap of 3): the two friends at the table get references too", () => {
    const raw = mockScript({ durationSec: 12, range: { min: 4, max: 10 } });
    const five = { ...raw, characters: [1, 2, 3, 4, 5].map(person), shots: raw.shots.map((sh) => ({ ...sh, characterIds: ["c1", "c4", "c5"] })) };
    const s = normalizeScript(five, { min: 4, max: 10 });
    expect(s.characters.map((c) => c.id)).toEqual(["c1", "c2", "c3", "c4", "c5"]);
    expect(s.shots[0].characterIds).toEqual(["c1", "c4", "c5"]);
  });

  it("parses spots, and drops a shot's spotId that its location does not have", () => {
    expect(parseSpot("fridge | the glass-door fridge | medium view from the pavement")).toEqual({ id: "fridge", name: "the glass-door fridge", view: "medium view from the pavement" });
    expect(parseSpot("no view here")).toBeNull();
    const raw = mockScript({ durationSec: 12, range: { min: 4, max: 10 } });
    const s = normalizeScript({ ...raw, shots: raw.shots.map((sh, i) => ({ ...sh, spotId: i === 0 ? "garage" : "fridge" })) }, { min: 4, max: 10 });
    expect(s.locations[0].spots.map((x) => x.id)).toEqual(["counter", "fridge"]);
    expect(s.shots[0].spotId).toBe("");
    expect(s.shots[1].spotId).toBe("fridge");
  });

  it("a take never moves from one spot to another, and films at most 2 shots", () => {
    const s = normalizeScript(mockScript({ durationSec: 12, range: { min: 4, max: 10 } }), { min: 4, max: 10 });
    s.shots.forEach((sh, i) => Object.assign(sh, { locationId: "l1", spotId: ["counter", "fridge", "fridge", "fridge", "counter", "counter"][i] ?? "counter", screenSec: 2, cutToNext: "hard_cut" }));
    const sc = scenesOf(s, { min: 3, max: 15 });
    const ids = s.shots.map((x) => x.id);
    expect(MAX_SHOTS_PER_TAKE).toBe(2);
    expect(sc.map((x) => x.shotIds)).toEqual([[ids[0]], [ids[1], ids[2]], [ids[3]], [ids[4], ids[5]]]);
    for (const x of sc) expect(new Set(x.shotIds.map((id) => s.shots.find((y) => y.id === id)!.spotId)).size).toBe(1);
  });

  it("with more images than fit, every person is kept before the product, the place and the guide", () => {
    const img = (label: string) => ({ bytes: Buffer.from(label), mime: "image/png", label });
    const people = [1, 2, 3, 4, 5].map((i) => img(`the person: P${i}`));
    const things = [img("the product"), img("the location, close view: fridge"), img("the location")];
    const [first] = videoLadder(img("guide"), people, things, [img("board")]);
    expect(first.references).toHaveLength(8);
    for (const p of people) expect(first.references).toContain(p);
    expect(first.references.map((r) => r.label)).toContain("the location, close view: fridge");
  });

  it("tells the director to cast everyone on screen and to film one spot per shot", () => {
    const b = listBriefs()[0];
    const text = scriptPromptForCast(b, "realistic", { min: 4, max: 10 }, { product: 0, characters: 0, locations: 0 }, "plan", {});
    expect(text).not.toMatch(/0 to 3 people/);
    expect(text).toMatch(/CAST: every person who appears on screen/);
    expect(text).toMatch(/SPOTS: in every location/);
    expect(text).toContain('spots ["id | name | what the camera sees there", ...]');
  });

  it("a mock run makes a checked close view per used spot from the wide plate, and sends it with the take", async () => {
    const id = createDirectorRun({ briefId, vendors: VENDORS }).runId;
    await waitIdle(id);
    const snap = directorSnapshot(id)!;
    expect(snap.run.status).toBe("completed");
    const keys = snap.steps.map((x) => x.key);
    expect(keys.some((k) => /^ref:spot:l1:counter:image:1$/.test(k))).toBe(true);
    expect(keys.some((k) => /^ref:spot:l1:counter:choice$/.test(k))).toBe(true);
    // only spots a shot uses get a view (the mock's shots are all at the counter)
    expect(keys.some((k) => k.startsWith("ref:spot:l1:fridge"))).toBe(false);
  });
});

describe("Director pipeline: the video check sees the whole clip", () => {
  it("spreads the sampled frames from the first to the last (a 15 s take at 2 fps is 30 frames; 24 are kept)", async () => {
    const { spreadFrames } = await import("@/lib/director/runner");
    const frames = Array.from({ length: 30 }, (_, i) => (i + 0.5) / 2);
    const kept = spreadFrames(frames, 24);
    expect(kept).toHaveLength(24);
    expect(kept[0]).toBe(0.25);
    expect(kept.at(-1)).toBe(14.75);
    expect(spreadFrames([1, 2, 3], 24)).toEqual([1, 2, 3]);
  });
});
