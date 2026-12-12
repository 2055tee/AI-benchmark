import type { Vendor } from "@/config/models";
import type { VideoImage } from "@/lib/providers/types";
import type { DirectorScript, ScriptShot } from "./schemas";
import type { DirectorStyle } from "./types";
import { beatWindows, clipWords, stripTimestamps, takeWindows } from "./script";

/**
 * The video prompt of one take, written by code in the user's 7-part frame (2026-12-08):
 *   1 OVERALL    ratio, length, one take, cinematic, no subtitles / voice-over / dialogue / music
 *   2 REFERENCES which image is who and what; the images override the model's own ideas
 *   3 STYLE      live action, the grade, the light in a line
 *   4 CAMERA     the look of the whole ad
 *   5 BREAKDOWN  "a-b s · shot · beat · framing: what happens", each person tagged with their image
 *   6 AUDIO      the ambient sound and the few sounds that matter, timed
 *   7 AVOID      a short, concrete list
 * About 300-500 words. The 5,000-word prompt it replaces (floor plans, acting tasks, locks, craft notes) made Omni
 * keep the gist and drop the details and the late beats (Coke run 74671375).
 *
 * REFERENCES depends on the images really sent, which are chosen per attempt (a vendor may refuse images of
 * people), so takePrompt() leaves a slot and a tag after each person's name; fillReferences() fills them in.
 */

export const REFERENCES_SLOT = "[[REFERENCES]]";
const tagSlot = (id: string) => `[[ref:${id}]]`;

/** How a vendor names the n-th attached image (0-based): Omni's own tag, or plain words. */
export function imageTag(vendor: Vendor, i: number): string {
  return vendor === "gemini" ? `<IMAGE_REF_${i}>` : `[Image ${i + 1}]`;
}

export interface TakeInput {
  script: DirectorScript;
  /** the shots filmed in this take, in order (one shot in shot mode) */
  shots: ScriptShot[];
  /** length of the generated clip */
  durationSec: number;
  aspectRatio: string;
  style: DirectorStyle;
  /** the client's camera direction from the brief; its first sentence sets the look of the whole ad */
  cameraNote?: string;
}

const DEFAULT_CAMERA = "Cinema camera, natural lens character, shallow depth of field on close shots, subtle film grain.";
const firstSentence = (t?: string) => (t ?? "").trim().split(/(?<=[.!?])\s+/)[0] ?? "";
const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A capital first letter and a full stop at the end. */
const sentence = (t: string) => (t ? `${t[0].toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? "" : "."}` : "");

/** Each person's first mention in a line gets a tag slot after the name ("Mai's" -> "Mai's[[ref:c1]]"). */
function tagPeople(line: string, cast: { id: string; name: string }[]): string {
  return cast.reduce((t, c) => t.replace(new RegExp(`\\b${escapeRe(c.name)}(?:'s)?\\b`), (m) => `${m}${tagSlot(c.id)}`), line);
}

export function takePrompt(inp: TakeInput): string {
  const { script: s, shots } = inp;
  const first = shots[0];
  const loc = s.locations.find((l) => l.id === first.locationId);
  const win = takeWindows(shots);
  const live = inp.style !== "creative";
  const slowmo = shots.some((x) => /slow[ -]?mo/i.test(x.action));
  const cast = s.characters.filter((c) => shots.some((x) => x.characterIds.includes(c.id)));

  const overall = `${inp.aspectRatio}, ${inp.durationSec} s, one continuous take${shots.length > 1 ? " (the framing changes by a camera move, never a cut)" : ""}, cinematic framing, ${live ? "live action" : "stylised"}. No subtitles, captions or on-screen text (only the product's own label), no voice-over, no dialogue, no music.`;

  const style = [
    live ? "Photoreal live-action commercial: real people, real materials, real light." : "Stylised commercial: people, product and set stay consistent.",
    sentence(`${s.grade} colour grade`),
    sentence(clipWords(first.lighting || loc?.lighting, 30)),
  ]
    .filter(Boolean)
    .join(" ");

  const camera = sentence(clipWords(firstSentence(inp.cameraNote) || DEFAULT_CAMERA, 30));

  const breakdown = [
    `Opening frame: ${tagPeople(clipWords(first.startState, 45), cast)}`,
    ...shots.flatMap((x, i) => {
      const beatIds = x.storyboardBeatIds?.length ? ` · beat ${x.storyboardBeatIds.join(", ")}` : "";
      const head = `${win[i].start}-${win[i].end} s · shot ${x.id}${beatIds} · ${clipWords(x.camera.framing, 12)}, ${clipWords(x.camera.angle, 8)}, ${x.camera.lens}, ${clipWords(x.camera.movement, 15)}`;
      // the beats are the point of the prompt: a generous cap, cut at a clause, never mid-sentence
      const beats = beatWindows(x, win[i]);
      const body = beats.length ? beats.map((b) => `- ${b.start}-${b.end} s: ${clipWords(b.what, 50)}`) : [`- ${clipWords(stripTimestamps(x.action), 60)}`];
      return [head, ...body.map((l) => tagPeople(l, cast))];
    }),
  ].join("\n");

  // the few sounds that matter, on the take's clock (foley is timed from the start of its own shot)
  const sounds = shots
    .flatMap((x, i) => (x.foley ?? []).map((f) => ({ t: win[i].start + f.atSec, what: clipWords(f.sound, 12) })))
    .sort((a, b) => a.t - b.t)
    .slice(0, 4);
  const audio = [`Ambient: ${clipWords(first.sound.replace(/^[^:]{0,40}ambien[a-z]*:\s*/i, ""), 20)}`, ...sounds.map((x) => `- at ${x.t.toFixed(1)} s: ${x.what}`)].join("\n");

  const avoid = [
    "subtitles, captions or any added text",
    "a camera or phone screen overlay (viewfinder frame, settings numbers, icons)",
    "people who are not in the references, or the same person twice",
    "the product changing shape, colour, logo or label",
    "the set changing or morphing",
    ...(slowmo ? [] : ["slow motion"]),
    ...(s.avoid ?? []).slice(0, 4),
  ];

  return [
    `OVERALL\n${overall}`,
    REFERENCES_SLOT,
    `STYLE\n${style}`,
    `CAMERA\n${camera}`,
    `BREAKDOWN\n${breakdown}`,
    `AUDIO\n${audio}`,
    `AVOID\n${avoid.join("; ")}.`,
  ].join("\n\n");
}

/** What an attached image is, in a few words, from its label. */
function describe(label: string): string {
  const m = (re: RegExp) => re.exec(label)?.[1];
  const product = m(/^the product: (.+)$/i);
  if (product) return `the product, ${product}`;
  const close = m(/^the location, close view: (.+)$/i);
  if (close) return `the set, close view: ${close}`;
  if (/^the location/i.test(label)) return `the set, wide view${m(/^the location: (.+)$/i) ? `: ${m(/^the location: (.+)$/i)}` : ""}`;
  if (/^composition guide/i.test(label)) return "storyboard sketch of the opening: staging and framing only, not a frame to copy, not a drawing style";
  const board = m(/^storyboard sketch, (.+)$/i);
  if (board) return `storyboard sketch, ${board}: staging only`;
  return label;
}

/**
 * Fills the REFERENCES section and the tags after each person's name for the images really sent, in their order.
 * A person in the take with no image (a vendor that refuses faces) is described in a line of words instead.
 */
export function fillReferences(prompt: string, vendor: Vendor, refs: VideoImage[], s: DirectorScript, shots: ScriptShot[], sheets?: Record<string, { keyFeatures: string[] }>): string {
  const lines: string[] = [];
  const imageOf = new Map<string, number>();
  refs.forEach((r, i) => {
    const label = r.label ?? "reference";
    const person = /^the person: (.+)$/i.exec(label)?.[1];
    const c = person ? s.characters.find((x) => x.name === person) : undefined;
    if (person) {
      if (c) imageOf.set(c.id, i);
      lines.push(`${imageTag(vendor, i)} = ${person}${c && c.id === s.characters[0]?.id ? " (hero)" : ""}`);
    } else lines.push(`${imageTag(vendor, i)} = ${describe(label)}`);
  });
  const cast = s.characters.filter((c) => shots.some((x) => x.characterIds.includes(c.id)));
  for (const c of cast) if (!imageOf.has(c.id)) lines.push(`${c.name} (no image): ${(sheets?.[c.id]?.keyFeatures?.length ? sheets[c.id].keyFeatures : c.keyFeatures).slice(0, 6).join(", ")}`);
  if (refs.length) lines.push("These images override your own ideas: faces, hair, bodies and wardrobe, the product's shape, colours, logo and label, and the set match them. Sketches guide staging only; the clip stays photoreal.");
  const section = lines.length ? `REFERENCES\n${lines.join("\n")}` : "";
  return prompt
    .replace(REFERENCES_SLOT + "\n\n", section ? `${section}\n\n` : "")
    .replace(REFERENCES_SLOT, section)
    .replace(/\[\[ref:([^\]]+)\]\]/g, (_, id: string) => (imageOf.has(id) ? ` (${imageTag(vendor, imageOf.get(id)!)})` : ""));
}
