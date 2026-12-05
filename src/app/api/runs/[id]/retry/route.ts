import { z } from "zod";
import { guard, ok } from "@/lib/api";
import { retryNode } from "@/lib/pipeline/runner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (req: Request, ctx: { params: Promise<{ id: string }> }) =>
  guard(async () => {
    const { id } = await ctx.params;
    const { nodeId } = z.object({ nodeId: z.string() }).parse(await req.json());
    retryNode(id, nodeId);
    return ok({ ok: true });
  });
