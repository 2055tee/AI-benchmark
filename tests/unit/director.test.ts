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
import { directorMockObject } from "@/lib/providers/mock-director";
import { directorScriptSchema } from "@/lib/director/schemas";
import { findFfmpeg } from "@/lib/media";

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
    const raw = directorScriptSchema.parse(directorMockObject("director_script", { durationSec: 12, range: { min: 4, max: 10 } }, "x"));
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
    expect(l.map((x) => x.label)).toEqual(["keyframe as first frame", "people + product references", "references without people", "text only"]);
    expect(l[2].references.map((r) => r.label)).toEqual(["product"]);
    expect(l[2].needsIdentityText).toBe(true);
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

  it("the budget cap stops a run, and resume continues without redoing finished steps", async () => {
    const id = createDirectorRun({ briefId, vendors: { ...VENDORS }, runCapUsd: 0.5 }).runId;
    await waitIdle(id);
    const stopped = directorSnapshot(id)!;
    expect(stopped.run.status).toBe("aborted_budget");
    const scriptSteps = stopped.steps.filter((s) => s.key === "script:draft").length;
    expect(scriptSteps).toBe(1);
    resumeDirector(id); // still capped: stops again, but the script is not paid for twice
    await waitIdle(id);
    expect(directorSnapshot(id)!.steps.filter((s) => s.key === "script:draft").length).toBe(1);
  });
});

describe("Director pipeline: video-model re-run", () => {
  it("reuses script, references and keyframes at $0 and only makes a new breakdown and clips", async () => {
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
    expect(new Set(paid)).toEqual(new Set(["breakdown", "video", "videocheck", "edit"]));
    expect(b.shots.every((s) => s.currentClip?.path && s.currentClip.path !== a.shots.find((x) => x.shot.id === s.shot.id)?.currentClip?.path)).toBe(true);
  });
});

describe("Director pipeline: product and packaging consistency", () => {
  it("keyframe checks compare against the approved references and check the packaging", async () => {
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
      .where(and(eq(directorSteps.runId, id), like(directorSteps.key, `keyframe:${productShot.id}:check:1`)))
      .get()!;
    expect(check.prompt).toContain("APPROVED references");
    expect(check.prompt).toContain("the product:");
    expect(check.prompt).toContain("Every package of the product shown is the real packaging");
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
    const raw = directorScriptSchema.parse(directorMockObject("director_script", { durationSec: 12, range: { min: 4, max: 10 } }, "x"));
    const s = normalizeScript(raw, { min: 4, max: 10 });
    s.shots.forEach((sh, i) => Object.assign(sh, { locationId: i < 3 ? "l1" : "l2", screenSec: 2, cutToNext: i === s.shots.length - 1 ? "none" : "cut_on_action" }));
    s.locations.push({ id: "l2", name: "balcony", description: "small balcony", timeOfDay: "morning", layout: "railing at the front", lighting: "soft daylight" });
    const sc = scenesOf(s, { min: 4, max: 15 });
    expect(sc.map((x) => x.shotIds)).toEqual([s.shots.slice(0, 3).map((x) => x.id), s.shots.slice(3).map((x) => x.id)]);
    expect(sc[0].durationSec).toBe(7);
    expect(sc[0].cutToNext).toBe(s.shots[2].cutToNext);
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
    const keyframed = snap.steps.filter((x) => x.step === "choice" && /^keyframe:/.test(x.key)).length;
    expect(keyframed).toBe(snap.script!.shots.length);
    expect(snap.stitches.at(-1)!.output!.clips.length).toBe(snap.shots.length);
  });
});

describe("Director pipeline: the ad never runs longer than the brief", () => {
  it("scales an overlong script down, and the end card counts", async () => {
    const { adBudget, fitLengths } = await import("@/lib/director/script");
    expect(adBudget({ durationSec: 15 })).toEqual({ max: 15, min: 13 });
    expect(adBudget({ durationSec: 15, endCard: { enabled: true } })).toEqual({ max: 12.5, min: 10.5 });
    expect(fitLengths([4, 4, 4], 15)).toEqual([4, 4, 4]);
    expect(fitLengths([6, 6, 6], 12).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(12);
    const raw = directorScriptSchema.parse(directorMockObject("director_script", { durationSec: 12, range: { min: 4, max: 10 } }, "x"));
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
    expect(text).toMatch(/NEVER on bare ground, concrete/);
    expect(text).toContain("BE SUPER SPECIFIC");
    expect(text).toMatch(/performance, blocking, camera/);
  });

  it("keyframe and video checks verify the acting and realism", async () => {
    const { keyframeChecklist, videoChecklist } = await import("@/lib/director/script");
    const raw = directorScriptSchema.parse(directorMockObject("director_script", { durationSec: 12, range: { min: 4, max: 10 } }, "x"));
    const s = normalizeScript(raw, { min: 4, max: 10 });
    const sh = s.shots.find((x) => x.characterIds.length && x.performance)!;
    expect(keyframeChecklist(s, sh, "realistic").join("\n")).toMatch(/Expressions and body language read as written/);
    expect(videoChecklist(s, sh, "realistic").join("\n")).toMatch(/acting reads clearly and naturally/);
    expect(videoChecklist(s, sh, "realistic").join("\n")).toMatch(/food never on bare ground/);
  });
});

describe("Director pipeline: fewer beats, fully played", () => {
  it("flags rushed beats and beats that need more time than the ad has", async () => {
    const { timingIssues, enforceTiming } = await import("@/lib/director/script");
    const raw = directorScriptSchema.parse(directorMockObject("director_script", { durationSec: 12, range: { min: 4, max: 10 } }, "x"));
    const s = normalizeScript(raw, { min: 4, max: 10 });
    s.shots.forEach((sh) => Object.assign(sh, { screenSec: 1.2, actionSec: 4.5 }));
    const issues = timingIssues(s, { max: 12, min: 10 });
    expect(issues.some((x) => /takes 4.5 s at natural speed/.test(x))).toBe(true);
    expect(issues.some((x) => /DROP or MERGE beats/.test(x))).toBe(true);
    // last resort: natural times first, then the hard limit
    const fixed = enforceTiming(s, { min: 4, max: 10 }, { max: 12 });
    expect(fixed.shots.reduce((a, x) => a + x.screenSec, 0)).toBeLessThanOrEqual(12);
    expect(fixed.shots.every((x) => x.durationSec >= x.editIn + x.screenSec - 1e-9)).toBe(true);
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
    const { keyframeChecklist, videoChecklist, locationChecklist } = await import("@/lib/director/script");
    const text = P.scriptPrompt(listBriefs()[0], "realistic", { min: 4, max: 10 }, { product: 0, characters: 0, locations: 0 });
    expect(text).toContain("SET, BLOCKING AND CONTINUITY");
    expect(text).toMatch(/layout, lighting/);
    const raw = directorScriptSchema.parse(directorMockObject("director_script", { durationSec: 12, range: { min: 4, max: 10 } }, "x"));
    const s = normalizeScript(raw, { min: 4, max: 10 });
    const sh = s.shots[0];
    expect(keyframeChecklist(s, sh, "realistic").join("\n")).toMatch(/matches the floor plan/);
    expect(keyframeChecklist(s, sh, "realistic").join("\n")).toMatch(/where the blocking puts them/);
    expect(videoChecklist(s, sh, "realistic").join("\n")).toMatch(/keeps its floor plan/);
    expect(locationChecklist(s, s.locations[0].id, "realistic").join("\n")).toMatch(/floor plan are visible/);
  });

  it("a scene take gets its other set-ups' keyframes as storyboard references", async () => {
    const { videoLadder } = await import("@/lib/director/runner");
    const img = (label: string) => ({ bytes: Buffer.from(""), mime: "image/png", label });
    const l = videoLadder(img("kf"), [img("person")], [img("product")], [img("storyboard s2")]);
    expect(l[0].references.map((r) => r.label)).toEqual(["storyboard s2", "person", "product"]);
    expect(l[0].label).toContain("storyboard");
  });
});
