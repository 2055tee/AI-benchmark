import { guard, ok } from "@/lib/api";
import { ensureBooted } from "@/lib/boot";
import { editSceneScript, revertSceneScript } from "@/lib/director/service";
import { sceneScriptSchema } from "../../../schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Step 9: save the reviewer's rewrite of one scene's shots (steps and people). Free: no model call. */
export const PATCH = (req: Request, ctx: { params: Promise<{ id: string }> }) =>
  guard(async () => {
    ensureBooted();
    const { id } = await ctx.params;
    const body = sceneScriptSchema.parse(await req.json());
    return ok(editSceneScript(id, body.unitId, body.shots));
  });

/** Puts a scene back as the director wrote it: DELETE ?unit=sc3 */
export const DELETE = (req: Request, ctx: { params: Promise<{ id: string }> }) =>
  guard(async () => {
    ensureBooted();
    const { id } = await ctx.params;
    const unit = new URL(req.url).searchParams.get("unit") ?? "";
    return ok(revertSceneScript(id, unit));
  });
