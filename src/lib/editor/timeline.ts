/**
 * The video editor's document and its timeline maths. Pure (no Node imports): the browser preview and the
 * ffmpeg render both use it, so the preview's clock and the rendered file agree.
 */

export const TRANSITIONS = ["cut", "dissolve", "fadeblack", "whip", "wipe"] as const;
export type Transition = (typeof TRANSITIONS)[number];

/** ffmpeg xfade name for each transition ("cut" has none). */
export const XFADE: Record<Exclude<Transition, "cut">, string> = { dissolve: "fade", fadeblack: "fadeblack", whip: "hblur", wipe: "wipeleft" };

export const TEXT_POSITIONS = ["top", "center", "lower-third", "bottom"] as const;
export type TextPosition = (typeof TEXT_POSITIONS)[number];

export const EDIT_GRADES = ["none", "neutral", "warm", "cool", "punchy", "soft"] as const;
export type EditGrade = (typeof EDIT_GRADES)[number];

export interface EditClip {
  /** unique in the document */
  id: string;
  /** media name of the source video in data/media */
  src: string;
  label: string;
  /** length of the source file (s), for the trim limits */
  srcSec: number;
  /** the part used: from `in` to `out` seconds of the source */
  in: number;
  out: number;
  /** 0.5 to 2 (slow motion to double speed) */
  speed: number;
  /** the clip's own sound (the ambience the video model made): 0 to 2 */
  volume: number;
  /** how this clip goes into the next one */
  transition: Transition;
  transitionSec: number;
}

export interface EditText {
  id: string;
  text: string;
  /** timeline seconds */
  start: number;
  end: number;
  position: TextPosition;
  /** font size as a fraction of the frame height */
  size: number;
  color: string;
}

export interface EditDoc {
  v: 1;
  aspect: "16:9" | "9:16" | "1:1";
  grade: EditGrade;
  clips: EditClip[];
  texts: EditText[];
  endCard: { enabled: boolean; seconds: number; logoPath: string | null; text: string };
  /** the clips' own sound under everything */
  ambient: { volume: number };
  music: { path: string | null; name: string; /** where the music starts on the timeline (s) */ at: number; /** where in the track it starts (s) */ offset: number; volume: number; fadeIn: number; fadeOut: number };
  /**
   * The noise-cancelling moment: at `at` (timeline s) the ambience drops by `duckDb` (muffled, like from inside
   * closed headphones) and the music rises from `musicBefore` to its full level, both over `ramp` seconds.
   */
  anc: { enabled: boolean; at: number; duckDb: number; muffle: boolean; ramp: number; musicBefore: number };
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** On-screen length of a clip (its trimmed part at its speed). */
export const clipLen = (c: Pick<EditClip, "in" | "out" | "speed">) => Math.max(0.1, (c.out - c.in) / (c.speed || 1));

/** The transition actually used between clip i and i+1: never longer than half of either clip. */
export function transitionLen(clips: EditClip[], i: number): number {
  const a = clips[i];
  const b = clips[i + 1];
  if (!a || !b || a.transition === "cut") return 0;
  const d = Math.min(a.transitionSec, clipLen(a) / 2, clipLen(b) / 2);
  return d > 0.05 ? r3(d) : 0;
}

export interface Placed {
  clip: EditClip;
  index: number;
  /** timeline start and end (s); a transition makes the next clip start before this one ends */
  start: number;
  end: number;
}

/** Where every clip sits on the timeline, the length of the cut (shots) and of the whole ad (with the end card). */
export function layout(doc: Pick<EditDoc, "clips" | "endCard">): { placed: Placed[]; shotsSec: number; totalSec: number } {
  const placed: Placed[] = [];
  let t = 0;
  doc.clips.forEach((clip, index) => {
    const start = index === 0 ? 0 : t - transitionLen(doc.clips, index - 1);
    const end = start + clipLen(clip);
    placed.push({ clip, index, start: r3(start), end: r3(end) });
    t = end;
  });
  const shotsSec = r3(t);
  const card = doc.endCard.enabled ? doc.endCard.seconds : 0;
  return { placed, shotsSec, totalSec: r3(shotsSec + card) };
}

/** The clip on screen at timeline time t (the incoming clip wins during a transition), or null on the end card. */
export function clipAt(placed: Placed[], t: number): Placed | null {
  for (let i = placed.length - 1; i >= 0; i--) if (t >= placed[i].start && t < placed[i].end) return placed[i];
  return null;
}

/** Source time inside a placed clip for timeline time t. */
export const sourceTime = (p: Placed, t: number) => p.clip.in + (t - p.start) * (p.clip.speed || 1);

/** Ambience gain (0..2) at timeline time t, for the preview: the noise-cancelling duck ramps in over `ramp`. */
export function ambientGain(doc: Pick<EditDoc, "ambient" | "anc">, t: number): number {
  const base = doc.ambient.volume;
  if (!doc.anc.enabled) return base;
  const k = clamp((t - doc.anc.at) / Math.max(0.05, doc.anc.ramp), 0, 1);
  const ducked = base * Math.pow(10, -doc.anc.duckDb / 20);
  return base + (ducked - base) * k;
}

/** Music gain at timeline time t (before fades), for the preview. */
export function musicGain(doc: Pick<EditDoc, "music" | "anc">, t: number): number {
  const v = doc.music.volume;
  if (!doc.anc.enabled) return v;
  const k = clamp((t - doc.anc.at) / Math.max(0.05, doc.anc.ramp), 0, 1);
  return v * (doc.anc.musicBefore + (1 - doc.anc.musicBefore) * k);
}

/** Fade multiplier of the music at timeline time t (fade in from `at`, fade out at the end of the ad). */
export function musicFade(doc: Pick<EditDoc, "music">, t: number, totalSec: number): number {
  const m = doc.music;
  if (t < m.at) return 0;
  const fin = m.fadeIn > 0 ? clamp((t - m.at) / m.fadeIn, 0, 1) : 1;
  const fout = m.fadeOut > 0 ? clamp((totalSec - t) / m.fadeOut, 0, 1) : 1;
  return fin * fout;
}

/** Splits clip `id` at timeline time t into two clips (no transition between them). Returns the new clips. */
export function splitAt(clips: EditClip[], id: string, t: number, newId: () => string): EditClip[] {
  const { placed } = layout({ clips, endCard: { enabled: false, seconds: 0, logoPath: null, text: "" } });
  const p = placed.find((x) => x.clip.id === id);
  if (!p) return clips;
  const at = sourceTime(p, t);
  if (at - p.clip.in < 0.2 || p.clip.out - at < 0.2) return clips;
  const a: EditClip = { ...p.clip, out: r3(at), transition: "cut" };
  const b: EditClip = { ...p.clip, id: newId(), in: r3(at) };
  return clips.flatMap((c) => (c.id === id ? [a, b] : [c]));
}

/** Makes a document safe to render: limits, order and lengths. */
export function sanitize(doc: EditDoc): EditDoc {
  const clips = doc.clips
    .filter((c) => c.src && c.out > c.in)
    .map((c) => {
      const srcSec = c.srcSec > 0 ? c.srcSec : c.out;
      const inn = clamp(c.in, 0, Math.max(0, srcSec - 0.1));
      return {
        ...c,
        srcSec,
        in: r3(inn),
        out: r3(clamp(c.out, inn + 0.1, srcSec)),
        speed: clamp(c.speed || 1, 0.5, 2),
        volume: clamp(c.volume ?? 1, 0, 2),
        transition: (TRANSITIONS as readonly string[]).includes(c.transition) ? c.transition : "cut",
        transitionSec: clamp(c.transitionSec ?? 0.5, 0.1, 2),
      };
    });
  const endCard = { ...doc.endCard, seconds: clamp(doc.endCard.seconds || 2.5, 0.5, 10) };
  const { totalSec } = layout({ clips, endCard });
  return {
    ...doc,
    clips,
    endCard,
    texts: doc.texts
      .filter((x) => x.text.trim())
      .map((x) => {
        const start = clamp(x.start, 0, totalSec);
        return { ...x, start: r3(start), end: r3(clamp(x.end, start + 0.2, Math.max(start + 0.2, totalSec))), size: clamp(x.size || 0.06, 0.02, 0.2) };
      }),
    ambient: { volume: clamp(doc.ambient.volume ?? 1, 0, 2) },
    music: { ...doc.music, at: clamp(doc.music.at, 0, totalSec), offset: Math.max(0, doc.music.offset), volume: clamp(doc.music.volume, 0, 2), fadeIn: clamp(doc.music.fadeIn, 0, 10), fadeOut: clamp(doc.music.fadeOut, 0, 10) },
    anc: { ...doc.anc, at: clamp(doc.anc.at, 0, totalSec), duckDb: clamp(doc.anc.duckDb, 0, 40), ramp: clamp(doc.anc.ramp, 0.05, 3), musicBefore: clamp(doc.anc.musicBefore, 0, 1) },
  };
}
