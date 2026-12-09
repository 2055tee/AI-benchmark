import { z } from "zod";
import { EDIT_GRADES, TEXT_POSITIONS, TRANSITIONS, type EditDoc } from "./timeline";

/** A file name in data/media (no folders). */
const mediaName = z.string().regex(/^[\w.-]+$/, "bad media name");
const num = z.coerce.number().finite();

/** The editor document as the browser sends it; `sanitize` (timeline.ts) then applies the limits. */
export const editDocSchema = z.object({
  v: z.literal(1).default(1),
  aspect: z.enum(["16:9", "9:16", "1:1"]),
  grade: z.enum(EDIT_GRADES),
  clips: z
    .array(
      z.object({
        id: z.string().min(1).max(40),
        src: mediaName,
        label: z.string().max(120).default(""),
        srcSec: num,
        in: num,
        out: num,
        speed: num.default(1),
        volume: num.default(1),
        transition: z.enum(TRANSITIONS).default("cut"),
        transitionSec: num.default(0.5),
      }),
    )
    .max(60),
  texts: z
    .array(
      z.object({
        id: z.string().min(1).max(40),
        text: z.string().max(200),
        start: num,
        end: num,
        position: z.enum(TEXT_POSITIONS).default("lower-third"),
        size: num.default(0.06),
        color: z.string().max(9).default("#ffffff"),
      }),
    )
    .max(30),
  endCard: z.object({ enabled: z.boolean(), seconds: num, logoPath: mediaName.nullable(), text: z.string().max(200) }),
  ambient: z.object({ volume: num }),
  music: z.object({ path: mediaName.nullable(), name: z.string().max(200), at: num, offset: num, volume: num, fadeIn: num, fadeOut: num }),
  anc: z.object({ enabled: z.boolean(), at: num, duckDb: num, muffle: z.boolean(), ramp: num, musicBefore: num }),
}) satisfies z.ZodType<EditDoc, any, any>;
