import { z } from "zod";
import { guard, ok } from "@/lib/api";
import { ensureBooted } from "@/lib/boot";
import { applySceneFix } from "@/lib/director/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const body = z.object({
  unitId: z.string().min(1).max(40),
  choices: z.array(z.object({ issueId: z.string().min(1).max(20), pick: z.union([z.number().int().min(0).max(5), z.enum(["mine", "keep"])]) })).max(40),
  /** null = save the script only (free); a mode = then re-make the scene (paid) */
  reroll: z.enum(["video", "keyframe", "video-no-keyframe"]).nullable().default(null),
});

/** Step 9, "Fix scene": the reviewer's choices go into the scene's script; optionally the scene is re-rolled with it. */
export const POST = (req: Request, ctx: { params: Promise<{ id: string }> }) =>
  guard(async () => {
    ensureBooted();
    const { id } = await ctx.params;
    const b = body.parse(await req.json());
    return ok(applySceneFix(id, b.unitId, b.choices, b.reroll));
  });
