import { guard, ok } from "@/lib/api";
import { ensureBooted } from "@/lib/boot";
import { runSnapshot } from "@/lib/pipeline/repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (_req: Request, ctx: { params: Promise<{ id: string }> }) =>
  guard(async () => {
    ensureBooted();
    const snap = runSnapshot((await ctx.params).id);
    return snap ? ok(snap) : ok({ error: "Run not found" }, 404);
  });
