import type { Vendor } from "@/config/models";
import type { DirectorScript, ScriptShot } from "./schemas";
import { craftText } from "./craft";
import { takeWindows } from "./script";

/**
 * The video prompt of one take (a scene, or a single shot) is built here, in code.
 * The plan's fixed facts (floor plan, light, blocking, product look, acting tasks, foley, sound) are copied
 * word for word from the director's script, so nothing is paraphrased away. The script model writes ONLY the
 * timed beats (`beats`), which are placed in the middle.
 *
 * Per vendor:
 *  - gemini (Omni) sees the first frame and the reference images itself, so it gets no FIRST FRAME and no
 *    ACTIVE REFERENCES identity text.
 *  - bytedance (Seedance) gets only the keyframe, so its prompt is the only description of the people, the
 *    product and the set: every block is included and there is no word cap.
 */
export interface AssembleInput {
  script: DirectorScript;
  /** the shots filmed in this take, in order (one shot in shot mode) */
  shots: ScriptShot[];
  /** length of the generated clip */
  durationSec: number;
  /** the timed beats written by the script model */
  beats: string;
  /** text character sheets by character id (written from the reference images) */
  sheets?: Record<string, { sheet: string; keyFeatures: string[] }>;
  /** CRAFT_COMMON (and CRAFT_OMNI for gemini) are added unless this is false */
  useCraftText?: boolean;
}

type Win = { start: number; end: number };

const label = (w: Win) => `${w.start}-${w.end} s`;
const uniq = (xs: string[]) => [...new Set(xs.map((x) => x.trim()).filter(Boolean))];
const block = (title: string, body: string) => (body.trim() ? `${title}\n${body.trim()}` : "");
const sentence = (t: string) => (/[.!?]$/.test(t.trim()) ? t.trim() : `${t.trim()}.`);

/** Entries with the same text next to each other become one entry over the joined time window (nothing is dropped). */
export function mergeWindows<T extends { w: Win; key: string }>(items: T[]): T[] {
  const out: T[] = [];
  for (const it of items) {
    const last = out[out.length - 1];
    if (last && last.key === it.key && Math.abs(last.w.end - it.w.start) < 1e-6) out[out.length - 1] = { ...last, w: { start: last.w.start, end: it.w.end } };
    else out.push(it);
  }
  return out;
}

/** One "- 0-3.6 s: text" line per run of identical text in neighbouring shots; a shot with no text keeps the runs apart. */
function windowLines(win: Win[], texts: string[]): string {
  const items = texts.map((t, i) => ({ w: win[i], key: t.trim() })).filter((x) => x.key);
  return mergeWindows(items)
    .map((x) => `- ${label(x.w)}: ${x.key}`)
    .join("\n");
}

export function assemblePrompt(vendor: Vendor, inp: AssembleInput): string {
  const { script: s, shots, beats } = inp;
  const first = shots[0];
  const loc = s.locations.find((l) => l.id === first.locationId);
  const win = takeWindows(shots);
  const omni = vendor === "gemini";
  const people = uniq(shots.flatMap((x) => x.characterIds))
    .map((id) => s.characters.find((c) => c.id === id))
    .filter((c): c is DirectorScript["characters"][number] => !!c);
  const productShown = shots.some((x) => x.productVisible);

  const context = `${loc ? `${loc.name}, ${loc.timeOfDay}.` : first.locationId}${s.story[first.beat] ? ` ${s.story[first.beat]}` : ""}`;

  // identity text: only for a model that does not get the reference images
  const refs = omni
    ? ""
    : [
        ...people.map((c) => {
          const sh = inp.sheets?.[c.id];
          return `- ${c.name}: ${(sh?.keyFeatures?.length ? sh.keyFeatures : c.keyFeatures).join(", ")}.${sh?.sheet ? ` ${sh.sheet}` : ""}`;
        }),
        ...(productShown ? [`- Product, ${s.product.name}: ${s.product.keyFeatures.join(", ")}.${s.product.packaging ? ` Packaging: ${s.product.packaging}.` : ""}`] : []),
      ].join("\n");

  const inFrame = windowLines(win, shots.map((x) => x.inFrame ?? ""));
  const blocking = windowLines(win, shots.map((x) => x.blocking ?? ""));
  const camera = windowLines(win, shots.map((x) => `${x.camera.framing}, ${x.camera.angle}, ${x.camera.lens}, ${x.camera.movement}`));

  // acting: each person's task as a block (the same task in neighbouring shots is one block over the joined window),
  // then the gaze and gestures of each shot, all verbatim
  const acting = people
    .flatMap((c) => {
      const mine = shots.flatMap((x, i) =>
        (x.actingTask ?? []).filter((t) => t.characterId === c.id).map((t) => ({ w: win[i], t, key: JSON.stringify([t.direction, t.motive, t.goal, t.obstacle, t.tactic]) })),
      );
      return mergeWindows(mine).map(
        ({ w, t }) => `ACTING TASK: ${c.name}, ${label(w)}\nSCENE DIRECTION (shared, unspoken): ${t.direction}\nMOTIVE: ${t.motive}\nGOAL: ${t.goal}\nOBSTACLE: ${t.obstacle}\nTACTIC: ${t.tactic}`,
      );
    })
    .join("\n\n");
  const gestures = windowLines(win, shots.map((x) => x.performance ?? ""));
  const performance = [acting, gestures ? `Gaze and gestures:\n${gestures}` : "", people.length ? "PERFORMANCE CONTINUITY: gaze stays engaged with the current target; natural blinking and breathing continue." : ""]
    .filter(Boolean)
    .join("\n\n");

  const lighting = uniq([loc?.lighting ?? "", ...shots.map((x) => x.lighting)]).map(sentence).join(" ");
  // foley is timed from the start of its own shot; the take's clock adds the shot's window start
  const foley = shots.flatMap((x, i) => (x.foley ?? []).map((f) => `- at ${(win[i].start + f.atSec).toFixed(1)} s: ${f.sound}`)).join("\n");
  const audio = [uniq(shots.map((x) => x.sound)).join("; "), foley ? `Foley:\n${foley}` : ""].filter(Boolean).join("\n");

  const locks = [
    ...uniq(shots.map((x) => x.productLook ?? "")),
    ...(omni && productShown && s.product.packaging ? [`Packaging, every unit: ${s.product.packaging}.`] : []),
    ...shots.slice(0, -1).map((x) => (x.cutBridge ? `Identical across the change of framing after ${x.id}: ${x.cutBridge}` : "")).filter(Boolean),
    "Same set, same people, same light in every beat.",
  ].join("\n");

  return [
    block("SCENE CONTEXT", context),
    block("ACTIVE REFERENCES", refs),
    block("LOCATION MAP", loc?.layout ?? ""),
    block("SET PIECES IN FRAME", inFrame),
    omni ? "" : block("FIRST FRAME", first.startState),
    block("BLOCKING", blocking),
    block("FORMAT", `One continuous take of ${inp.durationSec} seconds. The camera moves along one flowing path from the first frame to the last.`),
    block("CAMERA", camera),
    block("BEATS", beats),
    block("PERFORMANCE", performance),
    block("LIGHTING", lighting),
    block("AUDIO", audio),
    inp.useCraftText === false ? "" : craftText(vendor),
    block("POSITIVE LOCKS", locks),
  ]
    .filter(Boolean)
    .join("\n\n");
}
