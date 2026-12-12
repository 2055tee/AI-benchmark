import { z } from "zod";
import { guard, ok } from "@/lib/api";
import { ensureBooted } from "@/lib/boot";
import { fixOptions } from "@/lib/director/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const body = z.object({ unitId: z.string().min(1).max(40), issueId: z.string().min(1).max(20), mine: z.string().max(1000).default("") });

/** Step 9, "Fix scene", one issue: judge the reviewer's own version of a step (mine), or make new options (no mine). One Claude call. */
export const POST = (req: Request, ctx: { params: Promise<{ id: string }> }) =>
  guard(async () => {
    ensureBooted();
    const { id } = await ctx.params;
    const b = body.parse(await req.json());
    fixOptions(id, b.unitId, b.issueId, b.mine);
    return ok({ ok: true });
  });
