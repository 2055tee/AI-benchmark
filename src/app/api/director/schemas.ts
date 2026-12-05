import { z } from "zod";

const vendor = z.enum(["openai", "anthropic", "gemini", "bytedance"]);
export const directorRequestSchema = z.object({
  briefId: z.string().min(1),
  vendors: z.object({ script: vendor, image: vendor, video: vendor }),
  style: z.enum(["realistic", "creative"]).default("realistic"),
  runCapUsd: z.number().optional(), // ignored: no spend cap any more
  name: z.string().max(200).optional(),
  unit: z.enum(["shot", "scene"]).optional(),
  useCraftText: z.boolean().optional(),
});
export const noteSchema = z.object({ shotId: z.string().min(1), timeSec: z.number().nonnegative().nullable().optional(), text: z.string().min(1).max(2000) });
