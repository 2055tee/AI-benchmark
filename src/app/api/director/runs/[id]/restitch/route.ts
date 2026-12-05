import { guard, ok } from "@/lib/api";
import { ensureBooted } from "@/lib/boot";
import { restitch } from "@/lib/director/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Joins the current clips again with ffmpeg ($0: no model calls). */
export const POST = (_req: Request, ctx: { params: Promise<{ id: string }> }) =>
  guard(async () => {
    ensureBooted();
    restitch((await ctx.params).id);
    return ok({ ok: true });
  });
