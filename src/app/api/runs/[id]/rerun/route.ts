import { guard, ok } from "@/lib/api";
import { rerunWithCurrentPrompts } from "@/lib/pipeline/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (_req: Request, ctx: { params: Promise<{ id: string }> }) =>
  guard(async () => ok(rerunWithCurrentPrompts((await ctx.params).id), 201));
