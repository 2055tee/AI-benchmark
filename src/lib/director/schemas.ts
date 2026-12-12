import { z } from "zod";

/**
 * Director pipeline data shapes. Every field is required (no .optional()) so the same JSON schema
 * works with OpenAI's strict structured outputs, Claude's output_config and Gemini's response schema.
 */
const s = () => z.string().min(1);

export const CUTS = ["cut_on_action", "match_cut", "insert", "whip_pan", "dissolve", "hard_cut", "none"] as const;
export type CutType = (typeof CUTS)[number];
export const BEATS = ["hook", "build", "payoff", "close"] as const;
/** One colour grade for the whole ad, applied to every take so they look like one film. */
export const GRADES = ["neutral", "warm", "cool", "punchy", "soft"] as const;
export type Grade = (typeof GRADES)[number];

// ------------------------------------------------------------------ lens as a field of view

/** The field-of-view steps (degrees) the director may use: the anchor table of the Higgsfield camera skill. */
export const FOVS = [8, 12, 18, 29, 47, 63, 84, 107] as const;
export const FOV_LABELS = FOVS.map((n) => `${n}° FOV`) as unknown as readonly [string, ...string[]];
const DEFAULT_FOV = "47° FOV";

/**
 * Any lens text -> the nearest FOV step. Old scripts say "35mm" or "100mm macro": a focal length is converted
 * to its diagonal field of view on a full-frame sensor (24 mm = 84°, 50 mm = 47°, 85 mm = 29°). Unknown text gets 47°.
 */
export function snapFov(raw: unknown): string {
  const text = String(raw ?? "").toLowerCase();
  const num = parseFloat(text.replace(",", "."));
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_FOV;
  const deg = /mm/.test(text) ? (2 * Math.atan(43.27 / (2 * num)) * 180) / Math.PI : num;
  const best = FOVS.reduce((a, b) => (Math.abs(b - deg) < Math.abs(a - deg) ? b : a));
  return `${best}° FOV`;
}

// ------------------------------------------------------------------ step 1: director's script

/** One shot of the stored script (what the rest of the code reads). */
export const directorShotSchema = z.object({
  id: s(),
  beat: z.enum(BEATS),
  /** length of the clip the video model generates (whole seconds, inside the model's clip range) */
  durationSec: z.number(),
  /** how long the shot stays on screen in the edit: the director's choice, any length up to the clip */
  screenSec: z.number(),
  /** where in the generated clip the part kept on screen starts (seconds) */
  editIn: z.number(),
  /** how long the shot's action really takes at natural speed; screenSec may never be shorter */
  actionSec: z.number(),
  locationId: s(),
  characterIds: z.array(z.string()),
  propIds: z.array(z.string()),
  productVisible: z.boolean(),
  action: s(),
  /** the exact physical acting the camera sees, per person; no longer asked for (2026-12-08: the reactions are in actionSteps) */
  performance: z.string().default(""),
  /** where every person and the product are IN THE FLOOR PLAN, and where the camera stands and faces */
  blocking: s(),
  /** lens is a field of view in degrees (8 to 107); older scripts said "35mm" and are snapped */
  camera: z.object({ angle: s(), lens: z.preprocess(snapFov, z.enum(FOV_LABELS)), framing: s(), movement: s() }),
  lighting: s(),
  sound: s(),
  startState: s(),
  endState: s(),
  cutToNext: z.enum(CUTS),
  cutNote: z.string(),
  // ---- added 2026-12-05: every field has a default so scripts stored before it still parse.
  // inFrame, productLook, cutBridge and actingTask are no longer asked for (2026-12-08: they only fed the
  // 5,000-word video prompt); older scripts keep them.
  /** which storyboard beats (ids in storyboardBeats) this shot covers */
  storyboardBeatIds: z.array(z.string()).default([]),
  /** the set pieces visible in this shot, named as in the location's layout, with the product's exact position */
  inFrame: z.string().default(""),
  /** the exact look of the product in this shot, in positive words */
  productLook: z.string().default(""),
  /** what is identical on both sides of the cut into the next shot ("" for the last shot) */
  cutBridge: z.string().default(""),
  /** one acting task per person in frame (direction, motive, goal, obstacle, tactic) */
  actingTask: z.array(z.object({ characterId: s(), direction: s(), motive: s(), goal: s(), obstacle: s(), tactic: s() })).default([]),
  /** timed sounds of handling and eating: atSec is seconds from the start of THIS shot's action */
  foley: z.array(z.object({ atSec: z.number(), sound: s() })).default([]),
  // ---- added 2026-12-08
  /** every physical action of the shot in order with its real-life duration; code adds them up into actionSec */
  actionSteps: z.array(z.object({ sec: z.number(), what: s() })).default([]),
  /** the spot of the location (one of its spots) where the camera works in this shot; "" on older scripts */
  spotId: z.string().default(""),
});

/**
 * A spot of a location: one set piece and the space around it where shots are filmed (the fridge, the table).
 * Each spot gets its own reference view, so close shots have a picture of what the set looks like from there,
 * and a take never walks from one spot to another (a new spot is a new take). Added 2026-12-08.
 */
export const spotSchema = z.object({ id: s(), name: s(), view: s() });
export type LocationSpot = z.infer<typeof spotSchema>;

export const directorScriptSchema = z.object({
  title: s(),
  logline: s(),
  tagline: s(),
  grade: z.enum(GRADES),
  story: z.object({ hook: s(), build: s(), payoff: s(), close: s() }),
  /** the client's storyboard split into numbered beats before planning ([] when the client gave none); scripts made before this field have none */
  storyboardBeats: z.array(z.object({ id: s(), text: s() })).default([]),
  /** packaging: the real container (box, tray, bag...) with label and brand; "" when there is none. Part of the product, never a prop. */
  product: z.object({ name: s(), description: s(), packaging: z.string(), keyFeatures: z.array(s()) }),
  characters: z.array(
    z.object({
      id: s(),
      name: s(),
      role: s(),
      appearance: s(),
      wardrobe: s(),
      keyFeatures: z.array(s()),
    }),
  ),
  /** layout: the fixed floor plan of the set; lighting: the fixed light of the place (every shot there keeps it) */
  locations: z.array(z.object({ id: s(), name: s(), description: s(), timeOfDay: s(), layout: s(), lighting: s(), spots: z.array(spotSchema).default([]) })).min(1),
  props: z.array(z.object({ id: s(), name: s(), description: s(), hero: z.boolean() })),
  /** short, concrete things the video must never show, from the brief's own rules ("a bottle held by the neck"); added 2026-12-08 */
  avoid: z.array(z.string()).default([]),
  shots: z.array(directorShotSchema).min(1),
});
export type DirectorScript = z.infer<typeof directorScriptSchema>;

// ------------------------------------------------------------------ what Claude is asked for (a smaller schema)

/**
 * Claude turns the JSON schema into a grammar and refuses one that is too big, so the schema sent to Claude is
 * smaller than the stored script: nested object lists are lists of "a | b | c" strings, and the enums are plain
 * strings. normalizeScript() (script.ts) turns this back into the stored shape and snaps every string to the
 * nearest allowed value; directorScriptSchema then validates the result.
 *   storyboardBeats  "b1 | text"
 *   foley            "atSec | sound"
 *   actionSteps      "sec | what happens"
 *   spots            "id | name | what the camera sees there"
 */
export const directorWireShotSchema = directorShotSchema
  .omit({ performance: true, inFrame: true, productLook: true, cutBridge: true, actingTask: true })
  .extend({
    beat: z.string(),
    cutToNext: z.string(),
    camera: z.object({ angle: s(), lens: z.string(), framing: s(), movement: s() }),
    storyboardBeatIds: z.array(z.string()),
    foley: z.array(z.string()),
    actionSteps: z.array(z.string()),
    spotId: z.string(),
  });
export const directorWireSchema = directorScriptSchema.extend({
  grade: z.string(),
  storyboardBeats: z.array(z.string()),
  locations: z.array(z.object({ id: s(), name: s(), description: s(), timeOfDay: s(), layout: s(), lighting: s(), spots: z.array(z.string()) })).min(1),
  avoid: z.array(z.string()),
  shots: z.array(directorWireShotSchema).min(1),
});
export type DirectorWire = z.infer<typeof directorWireSchema>;

/**
 * Still too big for one request (about 3,300 characters against a limit near 3,100), so the director is asked twice:
 * call 1 writes the plan (everything but the shots), call 2 writes the shots from that plan. They are merged before
 * normalizeScript().
 */
export const directorPlanWireSchema = directorWireSchema.omit({ shots: true });
export const directorShotsWireSchema = z.object({ shots: z.array(directorWireShotSchema).min(1) });

/**
 * Step 9, "Fix scene": the steps of one scene that must change, found from the reviewer's notes and the failed
 * checks. Each option is the new steps ("sec | what happens" strings) that replace one step. A contradiction has
 * one option, a step too hard for the video model three.
 */
export const sceneReviewWireSchema = z.object({
  issues: z.array(
    z.object({
      shot: z.string(),
      step: z.number(),
      kind: z.enum(["contradiction", "hard"]),
      note: z.number(),
      why: z.string(),
      options: z.array(z.array(z.string())),
    }),
  ),
  lookNotes: z.array(z.number()),
  summary: z.string(),
});
export type SceneReviewWire = z.infer<typeof sceneReviewWireSchema>;

/** Step 9, "Fix scene": the verdict on the reviewer's own version of a step, or new options for it. */
export const beatOptionsWireSchema = z.object({ hard: z.boolean(), why: z.string(), options: z.array(z.array(z.string())) });
export type BeatOptionsWire = z.infer<typeof beatOptionsWireSchema>;
export type DirectorPlanWire = z.infer<typeof directorPlanWireSchema>;
export type DirectorShotsWire = z.infer<typeof directorShotsWireSchema>;

export type ScriptShot = DirectorScript["shots"][number];
export type ScriptCharacter = DirectorScript["characters"][number];

// ------------------------------------------------------------------ step 2: text character sheet

/** Written from the character's reference image, for video models that cannot take a face image (Seedance). */
export const characterSheetSchema = z.object({
  sheet: s(),
  keyFeatures: z.array(s()).min(1),
});
export type CharacterSheet = z.infer<typeof characterSheetSchema>;

// ------------------------------------------------------------------ steps 3 and 6: checks

export const checkSchema = z.object({
  items: z.array(z.object({ item: s(), ok: z.boolean(), note: z.string() })).min(1),
  /** what is wrong, written as instructions for the regeneration ("" when nothing is wrong) */
  fix: z.string(),
});
export type CheckResult = z.infer<typeof checkSchema>;

export const pickSchema = z.object({
  better: z.enum(["A", "B"]),
  reason: s(),
});
export type PickResult = z.infer<typeof pickSchema>;

// ------------------------------------------------------------------ step 4 (runs before 2026-12-08): shot breakdown

/** What the old breakdown step stored; read only to show older runs. The panel captions and take prompts are now written by code. */
export interface Breakdown {
  shots: { shotId: string; keyframePrompt: string; videoPrompt: string; continuityIn: string; continuityOut: string }[];
}

// ------------------------------------------------------------------ step 8: the editor watches each clip

/** Where to cut a generated clip, chosen by looking at its frames (the model rarely keeps the script's timing). */
/** One or more pieces of a take, in order (several pieces cut at the take's own internal cuts). */
export const editSchema = z.object({
  segments: z.array(z.object({ editIn: z.number(), screenSec: z.number() })).min(1),
  reason: s(),
});
export interface EditDecision {
  segments: { editIn: number; screenSec: number }[];
  /** first piece's start and the total kept (also what older edits stored) */
  editIn: number;
  screenSec: number;
  reason: string;
}

