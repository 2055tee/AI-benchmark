import { z } from "zod";
import { guard, ok } from "@/lib/api";
import { ensureBooted } from "@/lib/boot";
import { discardSceneFix, fixScene } from "@/lib/director/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const body = z.object({ unitId: z.string().min(1).max(40), ask: z.string().max(1000).default("") });

/** Step 9, "Fix scene": one Claude call compares the scene's notes and failed checks with its script; the choices wait for the reviewer. */
export const POST = (req: Request, ctx: { params: Promise<{ id: string }> }) =>
  guard(async () => {
    ensureBooted();
    const { id } = await ctx.params;
    const b = body.parse(await req.json());
    fixScene(id, b.unitId, b.ask);
    return ok({ ok: true });
  });

/** Drops the proposal, script unchanged: DELETE ?unit=sc3 */
export const DELETE = (req: Request, ctx: { params: Promise<{ id: string }> }) =>
  guard(async () => {
    ensureBooted();
    const { id } = await ctx.params;
    return ok(discardSceneFix(id, new URL(req.url).searchParams.get("unit") ?? ""));
  });
