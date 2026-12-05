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

// ------------------------------------------------------------------ step 1: director's script

export const directorScriptSchema = z.object({
  title: s(),
  logline: s(),
  tagline: s(),
  grade: z.enum(GRADES),
  story: z.object({ hook: s(), build: s(), payoff: s(), close: s() }),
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
  locations: z.array(z.object({ id: s(), name: s(), description: s(), timeOfDay: s(), layout: s(), lighting: s() })).min(1),
  props: z.array(z.object({ id: s(), name: s(), description: s(), hero: z.boolean() })),
  shots: z
    .array(
      z.object({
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
        /** the exact physical acting the camera sees, per person ("" when nobody is in shot) */
        performance: z.string(),
        /** where every person and the product are IN THE FLOOR PLAN, and where the camera stands and faces */
        blocking: s(),
        camera: z.object({ angle: s(), lens: s(), framing: s(), movement: s() }),
        lighting: s(),
        sound: s(),
        startState: s(),
        endState: s(),
        cutToNext: z.enum(CUTS),
        cutNote: z.string(),
      }),
    )
    .min(1),
});
export type DirectorScript = z.infer<typeof directorScriptSchema>;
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

// ------------------------------------------------------------------ step 4: shot breakdown

export const breakdownSchema = z.object({
  shots: z
    .array(
      z.object({
        shotId: s(),
        keyframePrompt: s(),
        videoPrompt: s(),
        continuityIn: z.string(),
        continuityOut: z.string(),
      }),
    )
    .min(1),
});
export type Breakdown = z.infer<typeof breakdownSchema>;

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

// ------------------------------------------------------------------ scene mode: one take per scene

export const scenePromptSchema = z.object({ videoPrompt: s() });
