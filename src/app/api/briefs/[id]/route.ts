import { guard, ok } from "@/lib/api";
import { deleteBrief, updateBrief } from "@/lib/pipeline/service";
import { briefSchema } from "@/lib/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const PUT = (req: Request, ctx: { params: Promise<{ id: string }> }) =>
  guard(async () => {
    const { id } = await ctx.params;
    const b = updateBrief(id, briefSchema.parse(await req.json()));
    return b ? ok(b) : ok({ error: "Not found" }, 404);
  });
export const DELETE = (_req: Request, ctx: { params: Promise<{ id: string }> }) =>
  guard(async () => {
    const { id } = await ctx.params;
    deleteBrief(id);
    return ok({ ok: true });
  });
