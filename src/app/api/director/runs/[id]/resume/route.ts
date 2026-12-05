import { guard, ok } from "@/lib/api";
import { ensureBooted } from "@/lib/boot";
import { resumeDirector } from "@/lib/director/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Continues a failed, cancelled or budget-stopped run. Finished steps are kept and not paid for again. */
export const POST = (_req: Request, ctx: { params: Promise<{ id: string }> }) =>
  guard(async () => {
    ensureBooted();
    resumeDirector((await ctx.params).id);
    return ok({ ok: true });
  });
