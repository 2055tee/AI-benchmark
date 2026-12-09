import { describe, expect, it } from "vitest";
import { ambientGain, clipAt, layout, musicGain, sanitize, sourceTime, splitAt, transitionLen, type EditClip, type EditDoc } from "@/lib/editor/timeline";
import { audioMixGraph } from "@/lib/editor/render";
import { editDocSchema } from "@/lib/editor/schema";

const clip = (id: string, p: Partial<EditClip> = {}): EditClip => ({ id, src: `${id}.mp4`, label: id, srcSec: 10, in: 0, out: 4, speed: 1, volume: 1, transition: "cut", transitionSec: 0.5, ...p });
const doc = (clips: EditClip[], p: Partial<EditDoc> = {}): EditDoc => ({
  v: 1,
  aspect: "16:9",
  grade: "neutral",
  clips,
  texts: [],
  endCard: { enabled: true, seconds: 2.5, logoPath: null, text: "" },
  ambient: { volume: 1 },
  music: { path: null, name: "", at: 0, offset: 0, volume: 0.8, fadeIn: 0.5, fadeOut: 1.5 },
  anc: { enabled: false, at: 5, duckDb: 20, muffle: true, ramp: 0.5, musicBefore: 0.2 },
  ...p,
});

describe("editor timeline", () => {
  it("places clips with cuts, transitions, speed and the end card", () => {
    const d = doc([clip("a", { transition: "dissolve" }), clip("b", { in: 1, out: 5, speed: 2 }), clip("c")]);
    const { placed, shotsSec, totalSec } = layout(d);
    // a: 0-4; b is 2 s at 2x, a 0.5 s dissolve is capped at half of b (1 s) -> 0.5: starts at 3.5
    expect(transitionLen(d.clips, 0)).toBe(0.5);
    expect(placed.map((p) => [p.start, p.end])).toEqual([
      [0, 4],
      [3.5, 5.5],
      [5.5, 9.5],
    ]);
    expect(shotsSec).toBe(9.5);
    expect(totalSec).toBe(12);
  });

  it("finds the clip and source time under the playhead (the incoming clip wins in a transition)", () => {
    const d = doc([clip("a", { transition: "dissolve" }), clip("b", { in: 1, out: 5, speed: 2 })]);
    const { placed } = layout(d);
    expect(clipAt(placed, 3.8)!.clip.id).toBe("b");
    expect(sourceTime(clipAt(placed, 4.5)!, 4.5)).toBeCloseTo(1 + (4.5 - 3.5) * 2);
    expect(clipAt(placed, 6)).toBeNull(); // the end card
  });

  it("splits a clip at the playhead into two cut-joined parts", () => {
    const clips = [clip("a", { in: 1, out: 5, transition: "dissolve" })];
    const out = splitAt(clips, "a", 1.5, () => "a2");
    expect(out.map((c) => [c.id, c.in, c.out, c.transition])).toEqual([
      ["a", 1, 2.5, "cut"],
      ["a2", 2.5, 5, "dissolve"],
    ]);
    expect(splitAt(clips, "a", 0.1, () => "x")).toBe(clips); // too close to the edge
  });

  it("ducks the ambience and raises the music at the noise-cancelling moment", () => {
    const d = doc([clip("a")], { anc: { enabled: true, at: 5, duckDb: 20, muffle: true, ramp: 0.5, musicBefore: 0.2 } });
    expect(ambientGain(d, 4)).toBe(1);
    expect(ambientGain(d, 6)).toBeCloseTo(0.1);
    expect(musicGain(d, 4)).toBeCloseTo(0.16);
    expect(musicGain(d, 6)).toBeCloseTo(0.8);
  });

  it("sanitize keeps trims inside the take and limits the values", () => {
    const d = sanitize(doc([clip("a", { in: -2, out: 99, speed: 9, transition: "bogus" as any })]));
    expect(d.clips[0]).toMatchObject({ in: 0, out: 10, speed: 2, transition: "cut" });
  });

  it("the API schema accepts a document and refuses a path outside data/media", () => {
    expect(editDocSchema.safeParse(doc([clip("a")])).success).toBe(true);
    expect(editDocSchema.safeParse(doc([clip("a", { src: "../app.db" })])).success).toBe(false);
  });
});

describe("editor sound mix", () => {
  it("without music or the moment: just the clips' sound, limited", () => {
    expect(audioMixGraph(doc([]), 10, false)).toBe("[0:a]aresample=48000,aformat=channel_layouts=stereo,volume=1.000[amb];[amb]alimiter=limit=0.95[a]");
  });

  it("with the moment: the ambience crossfades into a quieter, low-passed copy, and the music rises", () => {
    const g = audioMixGraph(doc([], { anc: { enabled: true, at: 7.5, duckDb: 20, muffle: true, ramp: 0.5, musicBefore: 0.15 }, music: { path: "m.mp3", name: "m", at: 1, offset: 3, volume: 0.8, fadeIn: 0.5, fadeOut: 1.5 } }), 17, true);
    expect(g).toContain("[ap]afade=t=out:st=7.500:d=0.500[a1]");
    expect(g).toContain("[aq]lowpass=f=420,lowpass=f=420,volume=0.1000,afade=t=in:st=7.500:d=0.500[a2]");
    expect(g).toContain("atrim=start=3.000");
    expect(g).toContain("adelay=1000:all=1");
    expect(g).toContain("volume='0.800*(0.150+(1-0.150)*clip((t-7.500)/0.500,0,1))':eval=frame");
    expect(g).toContain("afade=t=out:st=15.500:d=1.500");
    expect(g.endsWith("[amb][mus]amix=inputs=2:normalize=0:duration=first,alimiter=limit=0.95[a]")).toBe(true);
  });
});
