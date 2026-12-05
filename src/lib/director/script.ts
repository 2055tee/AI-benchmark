import { BEATS, CUTS, GRADES, snapFov, type DirectorScript, type DirectorWire, type ScriptShot } from "./schemas";
import type { DirectorStyle } from "./types";

const MAX_CAST = 3;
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
    };
  });
  return { ...w, grade: snapTo(w.grade, GRADES, "neutral"), storyboardBeats: parseList(w.storyboardBeats, parseBeat, "storyboardBeats", warnings), shots } as unknown as DirectorScript;
}

/** The inverse, for showing the director its own draft in the format it writes (the revision prompt). */
export function scriptToWire(s: DirectorScript) {
  return {
    ...s,
    storyboardBeats: (s.storyboardBeats ?? []).map((b) => `${b.id} | ${b.text}`),
    shots: s.shots.map((sh) => ({
      ...sh,
      actingTask: (sh.actingTask ?? []).map((t) => [t.characterId, t.direction, t.motive, t.goal, t.obstacle, t.tactic].join(" | ")),
      foley: (sh.foley ?? []).map((f) => `${f.atSec} | ${f.sound}`),
    })),
  };
}

/**
 * Makes a model-written script safe to run: whole-second shot lengths inside the allowed range,
 * unique shot ids, no references to people/places/props that do not exist, last cut "none".
 * Accepts what Claude wrote (see fromWire) or a stored script; `warnings` collects skipped malformed entries.
 */
export function normalizeScript(input: DirectorScript | DirectorWire, range: { min: number; max: number }, maxTotalSec?: number, warnings: string[] = []): DirectorScript {
  const s = fromWire(input, warnings);
  const characters = s.characters.slice(0, MAX_CAST);
  const charIds = new Set(characters.map((c) => c.id));
  const locIds = new Set(s.locations.map((l) => l.id));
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
    return {
      ...sh,
      id,
      durationSec,
      screenSec,
      editIn,
      locationId: locIds.has(sh.locationId) ? sh.locationId : s.locations[0].id,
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
  return { ...s, characters, props, storyboardBeats: beats, shots };
}

export const END_CARD_SEC = 2.5;

/**
 * How long the ad may run, the user's rule: never longer than the brief's length, up to 2 s shorter is
 * fine. The end card, when on, is part of that length.
 */
export function adBudget(b: { durationSec: number; endCard?: { enabled: boolean } }): { max: number; min: number } {
  const max = Math.max(2, (b.durationSec || 12) - (b.endCard?.enabled ? END_CARD_SEC : 0));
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
/** Packaging must be the real one in every image (the reason a croissant once switched between a tray and a bag). */
function packagingItems(s: DirectorScript): string[] {
  return s.product.packaging
    ? [`Every package of the product shown is the real packaging from the product reference: ${s.product.packaging}. No other container type, colour or brand name`]
    : [];
}
const CLEAN = "No broken anatomy (hands, fingers, faces, limbs) and no garbled or added text";

export function characterChecklist(s: DirectorScript, id: string, style: DirectorStyle): string[] {
  const c = s.characters.find((x) => x.id === id)!;
  return [
    `Exactly one person: ${c.name}`,
    "Looks like a real, ordinary person (natural skin texture, real hair), not a polished model or an airbrushed AI face",
    ...c.keyFeatures.map((f) => `${c.name}: ${f}`),
    `Wardrobe: ${c.wardrobe}`,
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
  return [
    `The place is ${l.name}: ${l.description}`,
    ...(l.layout ? [`The set pieces of the floor plan are visible in their planned place and form: ${l.layout}`] : []),
    `Time of day and light: ${l.timeOfDay}${l.lighting ? `; ${l.lighting}` : ""}`,
    "No people in the frame",
    styleItem(style),
    "No garbled or added text",
  ];
}

export function propChecklist(s: DirectorScript, id: string, style: DirectorStyle): string[] {
  const p = s.props.find((x) => x.id === id)!;
  return [
    `The prop is ${p.name}: ${p.description}`,
    `If it holds or shows the product, every unit is exactly the product in the product reference${s.product.packaging ? ` (${s.product.packaging})` : ""}, with the same brand name; no other packaging or invented brand`,
    "The prop alone on a plain background",
    styleItem(style),
  ];
}

export function keyframeChecklist(s: DirectorScript, shot: ScriptShot, style: DirectorStyle): string[] {
  const loc = s.locations.find((l) => l.id === shot.locationId)!;
  const cast = shot.characterIds.map((id) => s.characters.find((c) => c.id === id)!).filter(Boolean);
  const items = [`Location: ${loc.name}`];
  if (loc.layout) items.push(`The set matches the floor plan and the location reference (same set pieces in the same place and form; a shelf never becomes a table or counter): ${loc.layout}`);
  if (shot.blocking) items.push(`People, product and camera are where the blocking puts them in that set: ${shot.blocking}`);
  items.push(cast.length ? `Exactly ${cast.length} ${cast.length === 1 ? "person" : "people"} visible (${cast.map((c) => c.name).join(", ")}), no extra people` : "No people visible (hands at the edge of frame are fine)");
  for (const c of cast) items.push(`${c.name} matches the reference: ${c.keyFeatures.slice(0, 4).join("; ")}; wardrobe: ${c.wardrobe}`);
  if (shot.productVisible) {
    items.push(`The product matches the product reference: ${s.product.keyFeatures.join("; ")}`);
    items.push(...packagingItems(s));
  }
  for (const pid of shot.propIds) {
    const p = s.props.find((x) => x.id === pid);
    if (p) items.push(`Prop ${p.name} is present and looks like its reference: ${p.description}`);
  }
  items.push(`The moment shown is the shot's first frame: ${shot.startState}`);
  if (cast.length && shot.performance) items.push(`Expressions and body language read as written, natural and not exaggerated: ${shot.performance}`);
  items.push("Realistic: everything could happen in real life (food never on bare ground, concrete or dirty surfaces; objects at true size)");
  items.push(`Camera: ${shot.camera.framing}, ${shot.camera.angle}`);
  if (cast.length > 1) items.push(`Each person is on the side of frame the plan gives them: ${shot.startState}`);
  items.push(`Light: ${shot.lighting}`);
  items.push(styleItem(style));
  items.push(CLEAN);
  return items;
}

/** The plan text the checker compares an image against. */
export function shotSpec(s: DirectorScript, shot: ScriptShot): string {
  const loc = s.locations.find((l) => l.id === shot.locationId);
  return [
    `Shot ${shot.id} (${shot.beat}), on screen ${screenOf(shot)} s (from a ${shot.durationSec} s clip), in ${loc?.name ?? shot.locationId}.`,
    `First frame: ${shot.startState}`,
    `Action: ${shot.action}`,
    `Camera: ${shot.camera.framing}, ${shot.camera.angle}, ${shot.camera.lens}, ${shot.camera.movement}.`,
    `Light: ${shot.lighting}.`,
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
 * Groups the script's shots into scenes: a new scene starts at a change of place, after a dissolve
 * (a jump in time), or when the take would be longer than the video model allows.
 */
export function scenesOf(s: DirectorScript, clip: { min: number; max: number }): Scene[] {
  const groups: ScriptShot[][] = [];
  for (let i = 0; i < s.shots.length; i++) {
    const sh = s.shots[i];
    const cur = groups.at(-1);
    const prev = s.shots[i - 1];
    const screen = (cur ?? []).reduce((a, x) => a + screenOf(x), 0) + screenOf(sh);
    if (!cur || sh.locationId !== cur[0].locationId || prev?.cutToNext === "dissolve" || sceneNeed(screen) > clip.max) groups.push([sh]);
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

/** Yes/no checks for a generated clip, done on frames sampled through the whole clip. */
export function videoChecklist(s: DirectorScript, u: ScriptShot, style: DirectorStyle): string[] {
  const items: string[] = [];
  for (const id of u.characterIds) {
    const c = s.characters.find((x) => x.id === id);
    if (c) items.push(`${c.name} looks like the reference in every frame they appear in (same face, hair and wardrobe: ${c.keyFeatures.slice(0, 4).join("; ")})`);
  }
  if (u.productVisible) {
    items.push(`The product looks like the product reference in every frame: ${s.product.keyFeatures.join("; ")}`);
    if (s.product.packaging) items.push(`Every package shown is the real packaging from the product reference: ${s.product.packaging}. It never turns into another container, colour or brand`);
  }
  const loc = s.locations.find((l) => l.id === u.locationId);
  if (loc) items.push(loc.layout ? `The set keeps its floor plan in every frame and across every cut: ${loc.layout}. Nothing moves or turns into something else (a shelf never becomes a table or counter), and people stay where the blocking puts them` : `The place stays ${loc.name}`);
  const shotsOf = ((u as Scene).shotIds?.length ? (u as Scene).shotIds.map((id) => s.shots.find((x) => x.id === id)).filter((x): x is ScriptShot => !!x) : [u]);
  const looks = shotsOf.map((x) => x.productLook).filter(Boolean);
  if (looks.length) items.push(`The product looks exactly as described in every frame it appears in: ${looks.join(" ")}`);
  const frames = shotsOf.map((x) => x.inFrame).filter(Boolean);
  if (frames.length) items.push(`The set piece in frame matches the plan in every beat, with the product in its planned place: ${frames.join(" ")}`);
  const foley = shotsOf.flatMap((x) => (x.foley ?? []).map((f) => f.sound));
  if (foley.length) items.push(`The moments that make these sounds are visible on screen (the sounds themselves are not judged): ${foley.join("; ")}`);
  items.push("No glitches: nothing appears, duplicates, morphs or melts; hands, faces and the product stay intact; no sudden jump to a different picture");
  if (u.characterIds.length && u.performance) items.push(`The acting reads clearly and naturally, not exaggerated or blank: ${u.performance}`);
  if ((u as Scene).shotIds?.length > 1) items.push("Across the take's internal cuts, people keep their sides of frame and their direction of movement, and eyelines match (no jarring flips)");
  items.push("Realistic: everything could happen in real life (food never on bare ground, concrete or dirty surfaces; objects at true size)");
  if (!/slow[ -]?mo/i.test(u.action)) items.push("Motion plays at real-time speed (no slow motion)");
  items.push(style === "creative" ? "The look stays consistent with the plan" : "Looks like live-action footage, not CGI or animation");
  return items;
}

// ------------------------------------------------------------------ timing: every action plays at natural speed

/** Natural duration of a shot's action (scripts written before actionSec existed: its screen time). */
export const actionOf = (sh: { actionSec?: number; screenSec?: number; durationSec: number }) => (sh.actionSec && sh.actionSec > 0 ? sh.actionSec : screenOf(sh));

/**
 * The user's rule: fewer beats fully played beat more beats rushed. Lists what breaks it: a shot shorter
 * on screen than its action, beats that need more time than the ad has, an ad over or well under its length.
 */
export function timingIssues(s: DirectorScript, budget: { max: number; min: number }): string[] {
  const out: string[] = [];
  for (const sh of s.shots)
    if (sh.screenSec < actionOf(sh) - 0.25) out.push(`${sh.id} is on screen ${sh.screenSec} s but its action takes ${actionOf(sh)} s at natural speed: give it the time or simplify the action.`);
  const need = s.shots.reduce((a, x) => a + actionOf(x), 0);
  if (need > budget.max + 0.25) out.push(`The actions need ${need.toFixed(1)} s at natural speed but the ad is at most ${budget.max} s: shorten or simplify the beats the client did not write (every storyboard beat stays) so each beat plays at natural speed.`);
  const screen = s.shots.reduce((a, x) => a + x.screenSec, 0);
  if (screen > budget.max + 0.05) out.push(`The screen times add up to ${screen.toFixed(1)} s, over the hard limit of ${budget.max} s.`);
  if (screen < budget.min - 0.25) out.push(`The screen times add up to only ${screen.toFixed(1)} s; the ad should run ${budget.min}-${budget.max} s: let the beats breathe.`);
  return out;
}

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
 * Last resort after the director's revision: every shot gets at least its natural action time (and a clip
 * long enough to hold it), then everything is scaled to fit the hard length limit.
 */
export function enforceTiming(s: DirectorScript, range: { min: number; max: number }, budget: { max: number }): DirectorScript {
  const shots = s.shots.map((sh) => {
    const actionSec = Math.min(range.max, Math.max(0.5, Math.round(actionOf(sh) * 10) / 10));
    const screenSec = Math.max(sh.screenSec, actionSec);
    const durationSec = Math.min(range.max, Math.max(sh.durationSec, Math.ceil(Math.min(sh.editIn, 1) + screenSec)));
    const editIn = Math.max(0, Math.min(sh.editIn, durationSec - screenSec));
    return { ...sh, actionSec, screenSec: Math.min(screenSec, durationSec), durationSec, editIn };
  });
  const fitted = fitLengths(shots.map((x) => x.screenSec), budget.max);
  shots.forEach((x, i) => (x.screenSec = Math.floor(fitted[i] * 10) / 10));
  return { ...s, shots };
}
