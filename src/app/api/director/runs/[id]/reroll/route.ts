import { guard, ok } from "@/lib/api";
import { ensureBooted } from "@/lib/boot";
import { rerollScene } from "@/lib/director/service";
import { sceneRerollSchema } from "../../../schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Step 9: re-make one scene from its script as it is now, with all of its open notes, and re-stitch the ad. */
export const POST = (req: Request, ctx: { params: Promise<{ id: string }> }) =>
  guard(async () => {
    ensureBooted();
    const { id } = await ctx.params;
    const body = sceneRerollSchema.parse(await req.json());
    rerollScene(id, body.unitId, body.mode);
    return ok({ ok: true });
  });
