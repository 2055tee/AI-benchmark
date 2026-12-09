import { z } from "zod";

const vendor = z.enum(["openai", "anthropic", "gemini", "bytedance"]);
export const directorRequestSchema = z.object({
  briefId: z.string().min(1),
  vendors: z.object({ script: vendor, image: vendor, video: vendor }),
  style: z.enum(["realistic", "creative"]).default("realistic"),
  runCapUsd: z.number().optional(), // ignored: no spend cap any more
  name: z.string().max(200).optional(),
  unit: z.enum(["shot", "scene"]).optional(),
  /** re-make a failed video take automatically, once (default off: the human review decides) */
  retryVideo: z.boolean().optional(),
});
const frac = z.number().min(0).max(1);
/** an edit of an open note: its text, and optionally a new moment (clip and ad time) and box (null removes the box) */
export const noteEditSchema = z.object({
  text: z.string().min(1).max(2000),
  clipTimeSec: z.number().nonnegative().optional(),
  timeSec: z.number().nonnegative().nullable().optional(),
  box: z.object({ x: frac, y: frac, w: frac, h: frac }).nullable().optional(),
});
/** the reviewer's rewrite of a scene's shots (their steps and people; timing is not editable) */
export const sceneScriptSchema = z.object({
  unitId: z.string().min(1).max(40),
  shots: z
    .array(
      z.object({
        id: z.string().min(1).max(40),
        actionSteps: z.array(z.object({ sec: z.number().min(0.5).max(10), what: z.string().max(400) })).min(1).max(10),
        characterIds: z.array(z.string().max(40)).max(10),
      }),
    )
    .min(1)
    .max(6),
});
/** re-make one scene from its script as it is now (with its open notes) */
export const sceneRerollSchema = z.object({ unitId: z.string().min(1).max(40), mode: z.enum(["video", "keyframe", "video-no-keyframe"]).default("keyframe") });
/** a file name in data/media (no folders) */
const mediaName = z.string().regex(/^[\w.-]+$/, "bad media name").max(200);
export const noteSchema = z.object({
  shotId: z.string().min(1),
  timeSec: z.number().nonnegative().nullable().optional(),
  text: z.string().min(1).max(2000),
  clipTimeSec: z.number().nonnegative().optional(),
  clipPath: mediaName.optional(),
  box: z.object({ x: frac, y: frac, w: frac, h: frac }).optional(),
  ref: z.object({ path: mediaName, mime: z.string().max(60), label: z.string().max(200).default("the product"), scope: z.enum(["scene", "all"]).default("scene") }).optional(),
});
