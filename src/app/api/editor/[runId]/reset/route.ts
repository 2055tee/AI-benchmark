import { guard, ok } from "@/lib/api";
import { ensureBooted } from "@/lib/boot";
import { resetDoc } from "@/lib/editor/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Puts the run's own cut back on the timeline. */
export const POST = (_req: Request, ctx: { params: Promise<{ runId: string }> }) =>
  guard(async () => {
    ensureBooted();
    return ok({ doc: resetDoc((await ctx.params).runId) });
  });
