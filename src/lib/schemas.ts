import { z } from "zod";
import { DIRECTION_MAX_CHARS } from "@/lib/pipeline/direction";

const dirField = z.string().trim().max(DIRECTION_MAX_CHARS).default("");
export const directionSchema = z.object({
  story: dirField,
  hero: dirField,
  setting: dirField,
  storyboard: dirField,
  lighting: dirField,
  camera: dirField,
});

const assetImage = z.object({ path: z.string().regex(/^[0-9a-f-]{36}\.(png|jpg|webp)$/, "bad upload path"), mime: z.enum(["image/png", "image/jpeg", "image/webp"]) });
const assetGroup = z.object({ asReference: z.boolean().default(false), images: z.array(assetImage).max(6) });
export const assetsSchema = z
  .object({ product: assetGroup.optional(), characters: assetGroup.optional(), locations: assetGroup.optional(), angles: assetGroup.optional() })
  .default({});

export const endCardSchema = z
  .object({
    enabled: z.boolean().default(false),
    logo: assetImage.nullable().default(null),
    text: z.string().trim().max(80).default(""),
    logoOnly: z.boolean().default(false),
    background: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#ffffff"),
  })
  .default({ enabled: false, logo: null, text: "", logoOnly: false, background: "#ffffff" });

export const briefSchema = z.object({
  name: z.string().trim().min(1).max(120),
  product: z.string().trim().min(1).max(400),
  audience: z.string().trim().min(1).max(400),
  tone: z.string().trim().max(200).default(""),
  // whole or half seconds (e.g. 17.5 = a 15 s ad plus the 2.5 s end card)
  durationSec: z.coerce.number().min(4).max(60).refine((v) => Number.isInteger(v * 2), "Use whole or half seconds").default(12),
  aspectRatio: z.enum(["16:9", "9:16", "1:1"]).default("16:9"),
  brandNotes: z.string().trim().max(1000).default(""),
  direction: directionSchema.default({ story: "", hero: "", setting: "", storyboard: "", lighting: "", camera: "" }),
  assets: assetsSchema,
  endCard: endCardSchema,
});

export const styleSchema = z.object({
  tone: z.string().trim().min(1).max(300),
  visualStyle: z.string().trim().min(1).max(500),
  aspectRatio: z.enum(["16:9", "9:16", "1:1"]),
  durationSec: z.coerce.number().int().min(4).max(60),
  extraInstructions: z.string().trim().max(1000),
});
