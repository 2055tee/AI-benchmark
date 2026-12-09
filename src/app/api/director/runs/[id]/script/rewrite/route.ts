import { z } from "zod";
import { guard, ok } from "@/lib/api";
import { ensureBooted } from "@/lib/boot";
import { rewriteSceneScript } from "@/lib/director/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const body = z.object({ unitId: z.string().min(1).max(40), ask: z.string().max(1000).default("") });

/** Step 9: the director rewrites one scene's steps from the notes and the failed checks (one Claude call) and saves them. */
export const POST = (req: Request, ctx: { params: Promise<{ id: string }> }) =>
  guard(async () => {
    ensureBooted();
    const { id } = await ctx.params;
    const b = body.parse(await req.json());
    rewriteSceneScript(id, b.unitId, b.ask);
    return ok({ ok: true });
  });
