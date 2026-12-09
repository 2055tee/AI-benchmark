import { BEATS, CUTS, GRADES, snapFov, type DirectorScript, type DirectorWire, type LocationSpot, type ScriptShot } from "./schemas";
import type { DirectorStyle, ShotEdit } from "./types";

const MAX_HERO_PROPS = 2;

// ------------------------------------------------------------------ the wire format: what Claude writes -> the stored script

const norm = (x: unknown) =>
  String(x ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

/** A free-text answer -> the nearest allowed value: exact match, then one that contains the other, then the fallback. */
export function snapTo<T extends string>(raw: unknown, allowed: readonly T[], fallback: T): T {
  const v = norm(raw);
  if (!v) return fallback;
  return allowed.find((a) => a === v) ?? allowed.find((a) => v.includes(a) || a.includes(v)) ?? fallback;
}

type Beat = DirectorScript["storyboardBeats"][number];
type Acting = ScriptShot["actingTask"][number];
type Foley = ScriptShot["foley"][number];
const parts = (x: string) => x.split("|").map((t) => t.trim());

/** "b1 | text" -> { id: "b1", text }. An object in the stored shape passes through. null = malformed. */
export function parseBeat(x: unknown): Beat | null {
  if (x && typeof x === "object") {
    const o = x as Partial<Beat>;
    return o.id?.trim() && o.text?.trim() ? { id: o.id.trim(), text: o.text.trim() } : null;
  }
  const [id, ...rest] = parts(String(x ?? ""));
  const text = rest.join(" | ").trim();
  return id && /^[\w.-]+$/.test(id) && text ? { id, text } : null;
}

/** "characterId | direction | motive | goal | obstacle | tactic" -> object (a "|" inside the tactic is kept). */
export function parseActing(x: unknown): Acting | null {
  if (x && typeof x === "object") {
    const o = x as Partial<Acting>;
    const t = { characterId: o.characterId?.trim(), direction: o.direction?.trim(), motive: o.motive?.trim(), goal: o.goal?.trim(), obstacle: o.obstacle?.trim(), tactic: o.tactic?.trim() };
    return Object.values(t).every(Boolean) ? (t as Acting) : null;
  }
  const p = parts(String(x ?? ""));
  if (p.length < 6) return null;
  const t = { characterId: p[0], direction: p[1], motive: p[2], goal: p[3], obstacle: p[4], tactic: p.slice(5).join(" | ").trim() };
  return Object.values(t).every(Boolean) ? t : null;
}

/** "atSec | sound" -> object ("2.1 s | crisp snap" is fine too). */
export function parseFoley(x: unknown): Foley | null {
  if (x && typeof x === "object") {
    const o = x as Partial<Foley>;
    return Number.isFinite(Number(o.atSec)) && o.sound?.trim() ? { atSec: Number(o.atSec), sound: o.sound.trim() } : null;
  }
  const [at, ...rest] = parts(String(x ?? ""));
  const atSec = parseFloat(at ?? "");
  const sound = rest.join(" | ").trim();
  return Number.isFinite(atSec) && atSec >= 0 && sound ? { atSec, sound } : null;
}

type Step = ScriptShot["actionSteps"][number];

/** "sec | what happens" -> object ("1.5 s | she pulls the door open" is fine too). */
export function parseStep(x: unknown): Step | null {
  if (x && typeof x === "object") {
    const o = x as Partial<Step>;
    return Number(o.sec) > 0 && o.what?.trim() ? { sec: Number(o.sec), what: o.what.trim() } : null;
  }
  const [sec, ...rest] = parts(String(x ?? ""));
  const n = parseFloat(sec ?? "");
  const what = rest.join(" | ").trim();
  return Number.isFinite(n) && n > 0 && what ? { sec: n, what } : null;
}

/**
 * At most `max` words of a text: whole sentences while they fit, else its first `max` words. Keeps every prompt
 * built from the script short (the user's rule, 2026-12-08: no prompt that overwhelms the model).
 */
export function clipWords(text: string | undefined | null, max: number): string {
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!t) return "";
  const count = (x: string) => (x ? x.split(" ").length : 0);
  if (count(t) <= max) return t;
  // whole sentences, else whole clauses (cut at , ; :), else words: never a half sentence ending on "as she"
  const fit = (parts: string[]) => {
    let out = "";
    for (const p of parts) {
      const next = out ? `${out} ${p}` : p;
      if (count(next) > max) break;
      out = next;
    }
    return out;
  };
  const sentences = fit(t.split(/(?<=[.!?])\s+/));
  if (sentences) return sentences;
  const clauses = fit(t.split(/(?<=[,;:])\s+/)).replace(/[,;:]$/, "");
  if (count(clauses) >= max / 3) return clauses;
  return t.split(" ").slice(0, max).join(" ");
}

/** "id | name | what the camera sees there" -> object. The id is a short lowercase word ("fridge"). */
export function parseSpot(x: unknown): LocationSpot | null {
  if (x && typeof x === "object") {
    const o = x as Partial<LocationSpot>;
    return o.id?.trim() && o.name?.trim() && o.view?.trim() ? { id: o.id.trim(), name: o.name.trim(), view: o.view.trim() } : null;
  }
  const [id, name, ...rest] = parts(String(x ?? ""));
  const view = rest.join(" | ").trim();
  return id && /^[\w.-]+$/.test(id) && name && view ? { id, name, view } : null;
}

/** Parses a list of entries, skips malformed ones (trimmed, never thrown) and reports each skipped entry in `warnings`. */
function parseList<T>(list: unknown, one: (x: unknown) => T | null, where: string, warnings: string[]): T[] {
  if (!Array.isArray(list)) return [];
  const out: T[] = [];
  list.forEach((x, i) => {
    const v = one(x);
    if (v) out.push(v);
    else warnings.push(`skipped ${where}[${i}]: ${JSON.stringify(x).slice(0, 120)}`);
  });
  return out;
}

/**
 * What Claude wrote (string lists, plain-string enums) -> the stored script shape: the string entries are parsed
 * into objects and grade, beat, cutToNext and lens are snapped to the nearest allowed value. A stored script
 * passes through unchanged, so this is safe to call on either. directorScriptSchema validates the result.
 */
export function fromWire(w: DirectorWire | DirectorScript, warnings: string[] = []): DirectorScript {
  const shots = (w.shots ?? []).map((sh, i, all) => {
    const x = sh as unknown as Record<string, unknown> & { camera: Record<string, unknown> };
    return {
      ...sh,
      beat: snapTo(x.beat, BEATS, i === 0 ? "hook" : i === all.length - 1 ? "close" : "build"),
      cutToNext: snapTo(x.cutToNext, CUTS, "hard_cut"),
      camera: { ...x.camera, lens: snapFov(x.camera?.lens) },
      actingTask: parseList(x.actingTask, parseActing, `shots[${i}].actingTask`, warnings),
      foley: parseList(x.foley, parseFoley, `shots[${i}].foley`, warnings),
      actionSteps: parseList(x.actionSteps, parseStep, `shots[${i}].actionSteps`, warnings),
    };
  });
  const locations = (w.locations ?? []).map((l, i) => ({ ...l, spots: parseList((l as { spots?: unknown }).spots, parseSpot, `locations[${i}].spots`, warnings) }));
  return { ...w, grade: snapTo(w.grade, GRADES, "neutral"), storyboardBeats: parseList(w.storyboardBeats, parseBeat, "storyboardBeats", warnings), locations, shots } as unknown as DirectorScript;
}

/** The inverse, for showing the director its own draft in the format it writes (the revision prompt). */
export function scriptToWire(s: DirectorScript) {
  return {
    ...s,
    storyboardBeats: (s.storyboardBeats ?? []).map((b) => `${b.id} | ${b.text}`),
    locations: s.locations.map((l) => ({ ...l, spots: (l.spots ?? []).map((x) => `${x.id} | ${x.name} | ${x.view}`) })),
    avoid: s.avoid ?? [],
    // the fields the director no longer writes stay out of what it is shown
    shots: s.shots.map(({ performance: _p, inFrame: _i, productLook: _l, cutBridge: _c, actingTask: _a, ...sh }) => ({
      ...sh,
      foley: (sh.foley ?? []).map((f) => `${f.atSec} | ${f.sound}`),
      actionSteps: (sh.actionSteps ?? []).map((x) => `${x.sec} | ${x.what}`),
    })),
  };
}

// ------------------------------------------------------------------ action steps: the director times every action

/** No physical action on screen reads in under this (a look, a reach, a grab). */
export const STEP_MIN_SEC = 1;
/** Something passing from one person to another: offer, the other reacts, takes it. */
export const HANDOFF_MIN_SEC = 2;
/**
 * A hand-over between people, written as a verb: "hands him the bottle", "hands it over", "passes it to",
 * "gives the can to", "offers it to", "holds the bottle out to him", "takes it from her". Not "her right hand"
 * or "gives a small nod".
 */
const HANDOFF =
  /\b(hands? (it|the|a|an|one|him|her|them|over)\b|hand(ed|ing) (it|the|a|an|one|him|her|them|over)\b|pass(es|ed|ing)? (it|the|a|an|one|him|her|them)\b.{0,40}\bto\b|(gives?|gave|giving|offers?|offered|offering) (it|the|a|an|one)\b.{0,40}\bto\b|(gives?|gave|giving|offers?|offered|offering) (him|her|them) (it|the|a|an|one|his|her)\b(?! (small |quick |slight |little )?(nod|smile|look|glance|wave|wink|grin)\b)|holds? (it|the [\w-]+|her [\w-]+|his [\w-]+)( [\w-]+)? out to\b|holds? out\b.{0,40}\bto\b|takes? (it|the [\w-]+) from\b)/i;

/** The least a step can take: a hand-over between people needs time to read, any action at least a second. */
export function stepFloor(what: string): number {
  return HANDOFF.test(what) ? HANDOFF_MIN_SEC : STEP_MIN_SEC;
}

/** The steps with each one raised to its floor (what the code believes, not what the director guessed). */
export function flooredSteps(steps: Step[]): Step[] {
  return steps.map((x) => ({ ...x, sec: Math.round(Math.max(x.sec, stepFloor(x.what)) * 10) / 10 }));
}

/** Natural duration of a shot's action from its steps (0 when it has none). */
export function stepsSec(steps: Step[] | undefined): number {
  return Math.round(flooredSteps(steps ?? []).reduce((a, x) => a + x.sec, 0) * 10) / 10;
}

/**
 * Makes a model-written script safe to run: whole-second shot lengths inside the allowed range,
 * unique shot ids, no references to people/places/props that do not exist, last cut "none".
 * Accepts what Claude wrote (see fromWire) or a stored script; `warnings` collects skipped malformed entries.
 */
export function normalizeScript(input: DirectorScript | DirectorWire, range: { min: number; max: number }, maxTotalSec?: number, warnings: string[] = []): DirectorScript {
  const s = fromWire(input, warnings);
  // no cap on the cast (the user's rule, 2026-12-08): every person on screen gets a reference, or the video model invents them
  const characters = s.characters.filter((c, i, all) => c.id && all.findIndex((x) => x.id === c.id) === i);
  const charIds = new Set(characters.map((c) => c.id));
  const locations = s.locations.map((l) => ({ ...l, spots: (l.spots ?? []).filter((x, i, all) => all.findIndex((y) => y.id === x.id) === i) }));
  const locIds = new Set(locations.map((l) => l.id));
  const spotIds = (locId: string) => new Set((locations.find((l) => l.id === locId)?.spots ?? []).map((x) => x.id));
  let heroes = 0;
  const props = s.props.map((p) => {
    const hero = p.hero && heroes < MAX_HERO_PROPS;
    if (hero) heroes++;
    return { ...p, hero };
  });
  const propIds = new Set(props.map((p) => p.id));
  // scripts stored before the storyboard fields have none of them: fill in the defaults
  const beats = (s.storyboardBeats ?? []).filter((b, i, all) => b.id && all.findIndex((x) => x.id === b.id) === i);
  const beatIds = new Set(beats.map((b) => b.id));
  const seen = new Set<string>();
  const shots = s.shots.slice(0, MAX_SHOTS).map((sh, i, all) => {
    let id = sh.id;
    if (seen.has(id)) id = `s${i + 1}`;
    seen.add(id);
    // the director picks the on-screen length freely; the clip is generated long enough to contain it
    const screen = Math.max(0.5, Number(sh.screenSec) || Number(sh.durationSec) || range.min);
    const editIn0 = Math.max(0, Number(sh.editIn) || 0);
    const durationSec = Math.min(range.max, Math.max(range.min, Math.round(Number(sh.durationSec) || 0), Math.ceil(editIn0 + Math.min(screen, range.max))));
    const screenSec = Math.round(Math.min(screen, durationSec) * 10) / 10;
    const editIn = Math.round(Math.min(editIn0, durationSec - screenSec) * 10) / 10;
    // the director's own actionSec is a guess; its timed steps (each raised to its floor) are what the code trusts
    const actionSteps = flooredSteps(sh.actionSteps ?? []);
    const actionSec = Math.max(Number(sh.actionSec) || 0, stepsSec(actionSteps));
    return {
      ...sh,
      id,
      actionSteps,
      actionSec,
      durationSec,
      screenSec,
      editIn,
      locationId: locIds.has(sh.locationId) ? sh.locationId : locations[0].id,
      // a spot of another location (or an unknown one) is dropped; the take then has the wide location view only
      spotId: spotIds(locIds.has(sh.locationId) ? sh.locationId : locations[0].id).has(sh.spotId ?? "") ? (sh.spotId as string) : "",
      characterIds: sh.characterIds.filter((c) => charIds.has(c)),
      propIds: sh.propIds.filter((p) => propIds.has(p)),
      camera: { ...sh.camera, lens: snapFov(sh.camera.lens) },
      // unknown beat ids are dropped here; coverageIssues() asks the director to cover the beats that are missing
      storyboardBeatIds: [...new Set((sh.storyboardBeatIds ?? []).filter((id) => beatIds.has(id)))],
      inFrame: sh.inFrame ?? "",
      productLook: sh.productLook ?? "",
      cutBridge: sh.cutBridge ?? "",
      actingTask: (sh.actingTask ?? []).filter((t) => charIds.has(t.characterId)),
      foley: (sh.foley ?? []).filter((f) => f.sound?.trim()).map((f) => ({ ...f, atSec: Math.max(0, Number(f.atSec) || 0) })).sort((a, b) => a.atSec - b.atSec),
      cutToNext: i === all.length - 1 ? ("none" as const) : sh.cutToNext === "none" ? ("hard_cut" as const) : sh.cutToNext,
    };
  });
  // the user's rule: the ad never runs longer than the brief; scale the director's screen times down if they overshoot
  if (maxTotalSec) {
    const fitted = fitLengths(shots.map((x) => x.screenSec), maxTotalSec);
    shots.forEach((x, i) => (x.screenSec = Math.floor(fitted[i] * 10) / 10));
  }
  const avoid = (s.avoid ?? []).map((x) => clipWords(String(x), 12)).filter(Boolean).slice(0, 5);
  return { ...s, characters, locations, props, avoid, storyboardBeats: beats, shots };
}

export const END_CARD_SEC = 2.5;
/** The closing product shot made from the client's real photo (stitch.ts), when the run has one. */
export const PACKSHOT_SEC = 2;

/**
 * How long the ad may run, the user's rule: never longer than the brief's length, up to 2 s shorter is
 * fine. The end card and the closing product shot, when the run has them, are part of that length.
 * `packshot` is set on a run's brief snapshot when the client's product photo is sharp enough for it.
 */
export function adBudget(b: { durationSec: number; endCard?: { enabled: boolean }; packshot?: unknown }): { max: number; min: number } {
  const max = Math.max(2, (b.durationSec || 12) - (b.endCard?.enabled ? END_CARD_SEC : 0) - (b.packshot ? PACKSHOT_SEC : 0));
  return { max, min: Math.max(1, max - 2) };
}

/** Scales lengths down (never up) so they add up to at most `cap`, each at least `floor`. */
export function fitLengths(lens: number[], cap: number, floor = 0.5): number[] {
  const total = lens.reduce((a, b) => a + b, 0);
  if (total <= cap + 1e-6) return lens;
  const f = cap / total;
  return lens.map((l) => Math.max(floor, Math.floor(l * f * 100) / 100));
}

/** Length of the finished ad before crossfades: the sum of what each shot shows on screen. */
export const totalSeconds = (s: DirectorScript) => s.shots.reduce((a, x) => a + screenOf(x), 0);

/** On-screen length of a shot (scripts written before screenSec existed show the whole clip). */
export const screenOf = (sh: { durationSec: number; screenSec?: number }) => (sh.screenSec && sh.screenSec > 0 ? sh.screenSec : sh.durationSec);
export const editInOf = (sh: { editIn?: number }) => (sh.editIn && sh.editIn > 0 ? sh.editIn : 0);

/**
 * Where each shot of a take sits on the take's clock: its planned on-screen time laid end to end from 0 s.
 * The beats prompt and the assembled blocks (acting task, foley, camera, blocking) use the same windows,
 * so every timestamp in one video prompt agrees.
 */
export function takeWindows(shots: { durationSec: number; screenSec?: number }[]): { start: number; end: number }[] {
  let t = 0;
  return shots.map((x) => {
    const start = t;
    t += screenOf(x);
    return { start: Math.round(start * 10) / 10, end: Math.round(t * 10) / 10 };
  });
}

/** At most this many shots: every shot costs a full generated clip, however short it is on screen. */
export const MAX_SHOTS = 8;

/**
 * Generated clip length range: the video model's own range, capped at 10 s. How long a shot stays on
 * screen is the director's choice (the clip is trimmed in the edit), so there is no pacing floor here.
 */
export function shotRange(minClip = 3, maxClip = 15): { min: number; max: number } {
  const min = Math.max(1, minClip);
  return { min, max: Math.max(min, Math.min(10, maxClip)) };
}

// ------------------------------------------------------------------ checklists (concrete yes/no items)

function styleItem(style: DirectorStyle): string {
  return style === "creative"
    ? "Style matches a creative, stylised commercial and stays consistent with the plan"
    : "Looks like a real photograph from a filmed commercial (not CGI, illustration or 3D render)";
}
/**
 * Checklist items about the product start with this tag. A product mismatch is the most serious failure:
 * between two attempts that both fail, the one whose product items pass is kept (runner.ts).
 */
export const PRODUCT_TAG = "PRODUCT: ";
export const isProductItem = (item: string) => item.startsWith(PRODUCT_TAG);
/** True when every product item of a check passed (also when there are none). */
export const productOk = (items: { item: string; ok: boolean }[]) => items.filter((x) => isProductItem(x.item)).every((x) => x.ok);

/** Packaging must be the real one in every image (the reason a croissant once switched between a tray and a bag). */
function packagingItems(s: DirectorScript): string[] {
  return s.product.packaging
    ? [`${PRODUCT_TAG}Every package of the product shown is the real packaging from the product reference: ${s.product.packaging}. No other container type, colour or brand name`]
    : [];
}
const CLEAN = "No broken anatomy (hands, fingers, faces, limbs) and no garbled or added text";

export function characterChecklist(s: DirectorScript, id: string, style: DirectorStyle): string[] {
  const c = s.characters.find((x) => x.id === id)!;
  return [
    `Exactly one person: ${c.name}`,
    "Looks like a real, ordinary person (natural skin texture, real hair), not a polished model or an airbrushed AI face",
    ...c.keyFeatures.slice(0, 6).map((f) => `${c.name}: ${clipWords(f, 10)}`),
    `Wardrobe: ${clipWords(c.wardrobe, 25)}`,
    "Shows a full-body view and a head-and-shoulders close-up of the same person on a plain background",
    styleItem(style),
    CLEAN,
  ];
}

export function productChecklist(s: DirectorScript, style: DirectorStyle): string[] {
  return [
    `The product is ${s.product.name}`,
    ...s.product.keyFeatures.map((f) => `Product: ${f}`),
    ...packagingItems(s),
    "The label is sharp and readable, not garbled",
    "The product alone on a plain background, no other objects",
    styleItem(style),
  ];
}

export function locationChecklist(s: DirectorScript, id: string, style: DirectorStyle): string[] {
  const l = s.locations.find((x) => x.id === id)!;
  // one short fact per item (2026-12-08): a whole floor plan as one item failed the image on any small detail
  return [
    `The place is ${l.name}: ${clipWords(l.description, 25)}`,
    ...(l.spots ?? []).map((sp) => `${sp.name} is visible`),
    `Time of day: ${clipWords(l.timeOfDay, 12)}`,
    "No people in the frame",
    styleItem(style),
    "No garbled or added text",
  ];
}

/** Checks for a spot's close view: the same place as the wide location plate, seen from that spot. */
export function spotChecklist(s: DirectorScript, locId: string, spotId: string, style: DirectorStyle): string[] {
  const l = s.locations.find((x) => x.id === locId)!;
  const sp = (l.spots ?? []).find((x) => x.id === spotId)!;
  return [
    `The same place as the wide location reference, seen from closer: ${clipWords(sp.view, 20)}`,
    `${sp.name} looks as it does in the wide location reference (same model, number of doors, colour and branding)`,
    "The same light and time of day as the wide location reference",
    "No people in the frame",
    styleItem(style),
    "No garbled or added text",
  ];
}

export function propChecklist(s: DirectorScript, id: string, style: DirectorStyle): string[] {
  const p = s.props.find((x) => x.id === id)!;
  return [
    `The prop is ${p.name}: ${clipWords(p.description, 20)}`,
    `${PRODUCT_TAG}If it holds or shows the product, every unit is exactly the product in the product reference${s.product.packaging ? ` (${s.product.packaging})` : ""}, with the same brand name; no other packaging or invented brand`,
    "The prop alone on a plain background",
    styleItem(style),
  ];
}

/**
 * Check of a storyboard sheet (the panels of `shots`, numbered from `first`, in a rows x cols grid). It checks
 * what the video model takes from it: the grid (code cuts it), the sketch style, and each panel's staging.
 * Likeness is loose on purpose: faces and surfaces come from the reference photos, not from the sketch.
 */
export function storyboardChecklist(s: DirectorScript, shots: ScriptShot[], grid: { rows: number; cols: number }, first: number): string[] {
  const blank = grid.rows * grid.cols - shots.length;
  const items = [
    `Exactly ${grid.rows} rows x ${grid.cols} columns of equal panels separated by white gutters, numbered ${first} to ${first + shots.length - 1} in reading order${blank ? `; the last ${blank} panel(s) empty` : ""}`,
    "Drawn as a grey pencil or marker storyboard sketch: not a photo, not a colour painting",
  ];
  // a panel is only a staging guide: who is in it and the framing, not every detail of the first frame
  shots.forEach((sh, i) => {
    const cast = sh.characterIds.map((id) => s.characters.find((c) => c.id === id)?.name ?? id);
    items.push(`Panel ${first + i} (${sh.id}): ${clipWords(sh.camera.framing, 12)}; ${cast.length ? `${cast.join(", ")} in frame` : "no people (hands at the edge are fine)"}${sh.productVisible ? "; the product is visible" : ""}`);
  });
  items.push("Each person keeps the same hair, build and wardrobe and the same screen side from panel to panel");
  items.push("No text other than the panel numbers");
  return items;
}

/** The plan text the checker compares an image against. */
export function shotSpec(s: DirectorScript, shot: ScriptShot): string {
  const loc = s.locations.find((l) => l.id === shot.locationId);
  return [
    `Shot ${shot.id} (${shot.beat}) in ${loc?.name ?? shot.locationId}.`,
    `First frame: ${clipWords(shot.startState, 40)}`,
    `Camera: ${shot.camera.framing}, ${shot.camera.angle}.`,
  ].join("\n");
}

// ------------------------------------------------------------------ scenes (one continuous take each)

/** A scene: consecutive shots in one place and moment, generated as one take. Shaped like a shot so the
 * clip, edit and stitch code works on scenes and shots alike. */
export interface Scene extends ScriptShot {
  shotIds: string[];
}

/** Clip length a scene needs: its planned screen time plus about 1 s of lead-in and tail (the beats are packed into the screen time). */
const sceneNeed = (screen: number) => Math.ceil(screen + 1);

/**
 * Most shots one take may film. Coke run 74671375 (2026-12-08): a 15 s take of three shots that also walked from
 * the fridge to the table dropped beats and morphed the set halfway through.
 */
export const MAX_SHOTS_PER_TAKE = 2;

/**
 * Groups the script's shots into scenes: a new scene starts at a change of place or of spot inside it (the fridge,
 * then the table), after a dissolve (a jump in time), after MAX_SHOTS_PER_TAKE shots, or when the take would be
 * longer than the video model allows.
 */
export function scenesOf(s: DirectorScript, clip: { min: number; max: number }): Scene[] {
  const groups: ScriptShot[][] = [];
  for (let i = 0; i < s.shots.length; i++) {
    const sh = s.shots[i];
    const cur = groups.at(-1);
    const prev = s.shots[i - 1];
    const screen = (cur ?? []).reduce((a, x) => a + screenOf(x), 0) + screenOf(sh);
    const newPlace = !cur || sh.locationId !== cur[0].locationId || (sh.spotId ?? "") !== (cur[0].spotId ?? "");
    if (newPlace || prev?.cutToNext === "dissolve" || cur!.length >= MAX_SHOTS_PER_TAKE || sceneNeed(screen) > clip.max) groups.push([sh]);
    else cur.push(sh);
  }
  return groups.map((g, k) => {
    const screen = g.reduce((a, x) => a + screenOf(x), 0);
    const last = g.at(-1)!;
    const uniq = (xs: string[]) => [...new Set(xs)];
    return {
      ...g[0],
      id: `sc${k + 1}`,
      shotIds: g.map((x) => x.id),
      durationSec: Math.min(clip.max, Math.max(clip.min, sceneNeed(screen))),
      screenSec: Math.round(screen * 10) / 10,
      editIn: 0.5,
      characterIds: uniq(g.flatMap((x) => x.characterIds)),
      propIds: uniq(g.flatMap((x) => x.propIds)),
      productVisible: g.some((x) => x.productVisible),
      action: g
        .map((x, j) => `Beat ${j + 1} (${x.id}, about ${screenOf(x)} s; ${x.camera.framing}, ${x.camera.angle}, ${x.camera.movement}): ${x.action}`)
        .join(" "),
      sound: uniq(g.map((x) => x.sound)).join("; "),
      actionSec: g.reduce((a, x) => a + (x.actionSec || screenOf(x)), 0),
      blocking: g.map((x) => (x.blocking ? `${x.id}: ${x.blocking}` : "")).filter(Boolean).join(" "),
      performance: g.map((x) => (x.performance ? `${x.id}: ${x.performance}` : "")).filter(Boolean).join(" "),
      endState: last.endState,
      cutToNext: last.cutToNext,
      cutNote: last.cutNote,
    };
  });
}

/** What gets generated as clips: scenes in scene mode, shots otherwise. */
export function unitsOf(s: DirectorScript, cfg: { unit?: "shot" | "scene"; shotSec: { min: number }; sceneMaxSec?: number }): ScriptShot[] {
  return cfg.unit === "scene" ? scenesOf(s, { min: cfg.shotSec.min, max: cfg.sceneMaxSec ?? 15 }) : s.shots;
}

/** The shot a unit starts with (its keyframe is the take's first frame). */
export const firstShotId = (u: ScriptShot) => (u as Scene).shotIds?.[0] ?? u.id;

/**
 * Yes/no checks for a generated clip, done on frames sampled through the whole clip. Only what a viewer would
 * notice (2026-12-08): the right people and no extras, every beat played, the product right, the set steady, no
 * glitches, real-time speed, the brief's own "never" rules. Set details (a fan's colour, a stool's place) are not checked.
 */
export function videoChecklist(s: DirectorScript, u: ScriptShot, style: DirectorStyle): string[] {
  const items: string[] = [];
  const shotsOf = (u as Scene).shotIds?.length ? (u as Scene).shotIds.map((id) => s.shots.find((x) => x.id === id)).filter((x): x is ScriptShot => !!x) : [u];
  const cast = u.characterIds.map((id) => s.characters.find((x) => x.id === id)).filter((c): c is DirectorScript["characters"][number] => !!c);
  for (const c of cast) items.push(`${c.name} looks like their reference image (face, hair, wardrobe) wherever they appear`);
  items.push(cast.length ? `The people are ${cast.map((c) => c.name).join(", ")}: nobody else in the action, nobody twice (passers-by far in the background are fine)` : "No people in the action (hands at the edge of frame are fine)");
  // every beat of the take, on the take's clock (the same beats the video prompt gives)
  const win = takeWindows(shotsOf);
  shotsOf.forEach((x, i) => {
    const beats = beatWindows(x, win[i]);
    if (beats.length) for (const b of beats) items.push(`Happens on screen (around ${b.start}-${b.end} s): ${clipWords(b.what, 30)}`);
    else items.push(`Happens on screen: ${clipWords(stripTimestamps(x.action), 30)}`);
  });
  if (u.productVisible) items.push(`${PRODUCT_TAG}The product looks like the product reference photos in every frame (shape, colours, logo and label; it never changes design)`);
  items.push("The set stays the same place as the location references; nothing in it morphs or changes between moments");
  items.push("No glitches: nothing appears, duplicates, merges, morphs or melts; hands, faces and the product stay intact");
  for (const a of s.avoid ?? []) items.push(`Never shown: ${a}`);
  if (!/slow[ -]?mo/i.test(u.action)) items.push("Motion plays at real-time speed (no slow motion)");
  items.push(style === "creative" ? "The look stays consistent with the plan" : "Looks like live-action footage, not CGI or animation");
  return items;
}

// ------------------------------------------------------------------ timing: every action plays at natural speed

/** Natural duration of a shot's action (scripts written before actionSec existed: its screen time). */
export const actionOf = (sh: { actionSec?: number; screenSec?: number; durationSec: number }) => (sh.actionSec && sh.actionSec > 0 ? sh.actionSec : screenOf(sh));

/**
 * Video models play actions slower than real life, so a shot is planned with this much screen time per second
 * of natural action (the action fills about 80% of it): the end of the action stays on screen.
 */
export const ACTION_MARGIN = 1.2;
/** Screen time a shot's action needs, with the margin. */
export const actionNeed = (sh: { actionSec?: number; screenSec?: number; durationSec: number }) => Math.round(actionOf(sh) * ACTION_MARGIN * 10) / 10;

/**
 * The latest time written in a shot's action text ("0-1.5 s: ...", "at 3.2s ..."), in seconds of the generated clip;
 * 0 when it has none. Speeds ("5 km/h") and angles are not times.
 */
export function lastActionTime(action: string): number {
  let max = 0;
  for (const m of action.matchAll(/(\d+(?:\.\d+)?)\s*(?:s|sec|secs|seconds)\b/gi)) max = Math.max(max, Number(m[1]));
  return max;
}

/**
 * The user's rule: fewer beats fully played beat more beats rushed. Lists what breaks it: a shot shorter
 * on screen than its action (with the margin for slow video models), an action whose own timestamps run past
 * the part that is shown, beats that need more time than the ad has, an ad over or well under its length.
 */
export function timingIssues(s: DirectorScript, budget: { max: number; min: number }): string[] {
  const out: string[] = [];
  for (const sh of s.shots) {
    if (!sh.actionSteps?.length)
      out.push(`${sh.id} has no actionSteps: list every physical action of the shot as "sec | what happens", timed at natural speed, so its real length can be checked.`);
    if (sh.screenSec < actionNeed(sh) - 0.25)
      out.push(`${sh.id} is on screen ${sh.screenSec} s but its action takes ${actionOf(sh)} s at natural speed, and video models play actions slower, so it needs about ${actionNeed(sh)} s on screen: give it the time or simplify the action.`);
    const last = lastActionTime(sh.action);
    const shownEnd = editInOf(sh) + sh.screenSec;
    if (last > shownEnd + 0.5 && last <= sh.durationSec + 0.5)
      out.push(`${sh.id}'s action runs to ${last} s of its clip, but only ${editInOf(sh)}-${shownEnd.toFixed(1)} s is on screen, so the end of the action is cut off: give it more screen time, start it earlier (editIn), or simplify the action. Its actionSec must cover everything the action text describes.`);
  }
  const need = s.shots.reduce((a, x) => a + actionNeed(x), 0);
  if (need > budget.max + 0.25) out.push(`The actions need about ${need.toFixed(1)} s on screen (natural speed plus the margin for slow video models) but the ad is at most ${budget.max} s: drop or simplify the beats the client did not write (every storyboard beat stays) so each beat plays at natural speed. Never rush a beat to fit.`);
  const screen = s.shots.reduce((a, x) => a + x.screenSec, 0);
  if (screen > budget.max + 0.05) out.push(`The screen times add up to ${screen.toFixed(1)} s, over the hard limit of ${budget.max} s.`);
  if (screen < budget.min - 0.25) out.push(`The screen times add up to only ${screen.toFixed(1)} s; the ad should run ${budget.min}-${budget.max} s: let the beats breathe.`);
  return out;
}

/** How far over the ad's length the timed actions may run before the run stops (rounding, small slack). */
export const OVERRUN_TOLERANCE_SEC = 1;

export interface StoryOverrun {
  /** screen time the actions need (natural speed with the margin) */
  need: number;
  max: number;
  /** the shots, longest need first, with the storyboard beats they carry */
  shots: { id: string; need: number; beats: string[] }[];
}

/**
 * The story does not fit the ad even after the director's revision: its timed actions need more screen time
 * than the ad has. The ad's length is a hard limit (real ad slots are fixed), so the run stops before any image
 * or video is paid for instead of squeezing the shots. null when it fits.
 */
export function storyOverrun(s: DirectorScript, budget: { max: number }): StoryOverrun | null {
  const need = Math.round(s.shots.reduce((a, x) => a + actionNeed(x), 0) * 10) / 10;
  if (need <= budget.max + OVERRUN_TOLERANCE_SEC) return null;
  const shots = s.shots.map((x) => ({ id: x.id, need: actionNeed(x), beats: x.storyboardBeatIds ?? [] })).sort((a, b) => b.need - a.need);
  return { need, max: budget.max, shots };
}

export function overrunMessage(o: StoryOverrun, storyboardBeats: { id: string; text: string }[] = []): string {
  const beat = (id: string) => storyboardBeats.find((b) => b.id === id)?.text;
  const lines = o.shots
    .slice(0, 4)
    .map((x) => `${x.id} needs ${x.need} s${x.beats.length ? ` (${x.beats.map((id) => (beat(id) ? `${id}: "${beat(id)!.slice(0, 70)}"` : id)).join("; ")})` : ""}`);
  return `Stopped before any images or video were made: at natural speed the story needs about ${o.need} s on screen, but the ad is ${o.max} s, even after the director's revision. Longest shots: ${lines.join(" · ")}. Shorten the storyboard or make the ad longer and start a new run, or press Resume to go ahead with the shots squeezed to fit.`;
}

/** No beat sent to the video model is shorter than this: quicker beats get skipped, not played (seen on Omni). */
export const MIN_BEAT_SEC = 1.5;

/**
 * A shot's timed steps laid onto its window of the take's clock and grouped so no beat is under MIN_BEAT_SEC:
 * the steps are stretched to fill the window (the margin for slow video models), then quick ones are merged
 * with their neighbours. [] when the shot has no steps.
 */
export function beatWindows(sh: { actionSteps?: Step[] }, win: { start: number; end: number }): { start: number; end: number; what: string }[] {
  const steps = flooredSteps(sh.actionSteps ?? []);
  const total = steps.reduce((a, x) => a + x.sec, 0);
  if (!steps.length || total <= 0) return [];
  const scale = Math.max(0, win.end - win.start) / total;
  const groups: { sec: number; what: string[] }[] = [];
  for (const st of steps) {
    const cur = groups.at(-1);
    if (cur && cur.sec * scale < MIN_BEAT_SEC) {
      cur.sec += st.sec;
      cur.what.push(st.what);
    } else groups.push({ sec: st.sec, what: [st.what] });
  }
  if (groups.length > 1 && groups.at(-1)!.sec * scale < MIN_BEAT_SEC) {
    const last = groups.pop()!;
    groups.at(-1)!.sec += last.sec;
    groups.at(-1)!.what.push(...last.what);
  }
  let t = win.start;
  return groups.map((g, i) => {
    const start = t;
    t = i === groups.length - 1 ? win.end : t + g.sec * scale;
    return { start: Math.round(start * 10) / 10, end: Math.round(t * 10) / 10, what: g.what.join("; then ") };
  });
}

/** The action text without its own clip timestamps ("0.0-0.4 s: "), for prompts that use beatWindows instead. */
export const stripTimestamps = (action: string) => action.replace(/\b\d+(?:\.\d+)?\s*(?:-|–|to)\s*\d+(?:\.\d+)?\s*s(?:ec(?:onds?)?)?\s*:\s*/gi, "");

/**
 * The client's storyboard must be on screen: every beat in "storyboardBeats" is covered by at least one shot,
 * and every beat id a shot lists exists. Plain code, no model call. `storyboard` is the client's own text:
 * when it is given but the director split nothing out of it, that is an issue too.
 */
export function coverageIssues(s: DirectorScript, storyboard = ""): string[] {
  const beats = s.storyboardBeats ?? [];
  const listed = s.shots.flatMap((x) => x.storyboardBeatIds ?? []);
  const covered = new Set(listed);
  const out: string[] = [];
  if (storyboard.trim() && !beats.length) out.push("The client gave a storyboard but storyboardBeats is empty: split the storyboard into numbered beats and cover each one in the shots.");
  for (const b of beats) if (!covered.has(b.id)) out.push(`Storyboard beat ${b.id} is not in any shot: "${b.text}". Add it as its own beat.`);
  for (const id of new Set(listed)) if (!beats.some((b) => b.id === id)) out.push(`A shot lists beat id ${id}, which is not in storyboardBeats.`);
  return out;
}

/**
 * Shrinks lengths to fit `cap`, taking only the time above each one's floor first (in proportion to it).
 * Only when the floors alone are over the cap are they shrunk too. `squeezed` lists the indexes cut below their floor.
 */
export function fitAboveFloors(lens: number[], floors: number[], cap: number): { lens: number[]; squeezed: number[] } {
  const total = lens.reduce((a, b) => a + b, 0);
  if (total <= cap + 1e-6) return { lens, squeezed: [] };
  const fl = lens.map((l, i) => Math.min(l, floors[i]));
  const floorSum = fl.reduce((a, b) => a + b, 0);
  if (floorSum <= cap + 1e-6) {
    const slack = total - floorSum;
    const f = slack > 0 ? (cap - floorSum) / slack : 0;
    return { lens: lens.map((l, i) => Math.floor((fl[i] + (l - fl[i]) * f) * 100) / 100), squeezed: [] };
  }
  const scaled = fitLengths(fl, cap);
  return { lens: scaled, squeezed: scaled.map((l, i) => (l < fl[i] - 0.05 ? i : -1)).filter((i) => i >= 0) };
}

/**
 * Last resort after the director's revision: every shot gets at least its natural action time (and a clip
 * long enough to hold it). To fit the hard length limit only the time above each action is shortened; a shot
 * is cut below its action time only when the actions alone are longer than the ad, and that shot is listed in
 * `squeezed` so the run page can show it (its action will be cut off on screen).
 */
export function enforceTiming(s: DirectorScript, range: { min: number; max: number }, budget: { max: number }): DirectorScript & { squeezed: string[] } {
  const shots = s.shots.map((sh) => {
    const actionSec = Math.min(range.max, Math.max(0.5, Math.round(actionOf(sh) * 10) / 10));
    const screenSec = Math.max(sh.screenSec, actionSec);
    const durationSec = Math.min(range.max, Math.max(sh.durationSec, Math.ceil(Math.min(sh.editIn, 1) + screenSec)));
    const editIn = Math.max(0, Math.min(sh.editIn, durationSec - screenSec));
    return { ...sh, actionSec, screenSec: Math.min(screenSec, durationSec), durationSec, editIn };
  });
  const fit = fitAboveFloors(shots.map((x) => x.screenSec), shots.map((x) => x.actionSec), budget.max);
  shots.forEach((x, i) => (x.screenSec = Math.floor(fit.lens[i] * 10) / 10));
  return { ...s, shots, squeezed: fit.squeezed.map((i) => shots[i].id) };
}

// ------------------------------------------------------------------ the reviewer's script edits (step 9)

/** A shot's action text rebuilt from its steps, timed on the part of the clip that is shown. */
export function actionFromSteps(sh: Pick<ScriptShot, "actionSteps" | "editIn" | "screenSec">): string {
  const beats = beatWindows(sh, { start: sh.editIn, end: sh.editIn + sh.screenSec });
  return beats.map((b) => `${b.start}-${b.end} s: ${b.what.replace(/[.\s]+$/, "")}.`).join(" ");
}

/**
 * The script with the reviewer's rewrites laid over it (DirectorConfig.scriptEdits). Only a shot's steps, its
 * action text (rebuilt from the steps) and its cast change: timing stays, so scenes and the edit keep their shape.
 */
export function applyScriptEdits(s: DirectorScript, edits?: Record<string, ShotEdit>): DirectorScript {
  if (!edits || !Object.keys(edits).length) return s;
  const known = new Set(s.characters.map((c) => c.id));
  return {
    ...s,
    shots: s.shots.map((sh) => {
      const e = edits[sh.id];
      if (!e?.actionSteps?.length) return sh;
      const next = { ...sh, actionSteps: e.actionSteps.map((x) => ({ sec: x.sec, what: x.what })), characterIds: e.characterIds.filter((id) => known.has(id)) };
      return { ...next, action: actionFromSteps(next) };
    }),
  };
}

/** The people of a shot: the ids given, plus anyone named in its steps (whole-word match on the name). */
export function castFromSteps(characters: { id: string; name: string }[], steps: { what: string }[], ids: string[]): string[] {
  const text = steps.map((x) => x.what).join(" ").toLowerCase();
  const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const named = characters.filter((c) => new RegExp(`\\b${esc(c.name.toLowerCase())}\\b`).test(text)).map((c) => c.id);
  const known = new Set(characters.map((c) => c.id));
  return [...new Set([...ids.filter((id) => known.has(id)), ...named])];
}
