import { guard, ok } from "@/lib/api";
import { cancelRun } from "@/lib/pipeline/runner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (_req: Request, ctx: { params: Promise<{ id: string }> }) =>
  guard(async () => {
    cancelRun((await ctx.params).id);
    return ok({ ok: true });
  });
