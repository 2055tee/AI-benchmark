import { guard, ok } from "@/lib/api";
import { cancelDirector } from "@/lib/director/runner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (_req: Request, ctx: { params: Promise<{ id: string }> }) =>
  guard(async () => ok({ cancelled: cancelDirector((await ctx.params).id) }));
