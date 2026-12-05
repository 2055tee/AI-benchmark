import { guard, ok } from "@/lib/api";
import { ensureBooted } from "@/lib/boot";
import { directorSnapshot } from "@/lib/director/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (_req: Request, ctx: { params: Promise<{ id: string }> }) =>
  guard(async () => {
    ensureBooted();
    const snap = directorSnapshot((await ctx.params).id);
    return snap ? ok(snap) : ok({ error: "Run not found" }, 404);
  });
