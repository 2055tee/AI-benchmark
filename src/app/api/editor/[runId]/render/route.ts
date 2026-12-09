import { z } from "zod";
import { guard, ok } from "@/lib/api";
import { ensureBooted } from "@/lib/boot";
import { renderEditor } from "@/lib/editor/service";
import { editDocSchema } from "@/lib/editor/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Saves the document and renders it with ffmpeg ($0: no model calls). Waits for the render. */
export const POST = (req: Request, ctx: { params: Promise<{ runId: string }> }) =>
  guard(async () => {
    ensureBooted();
    const { doc } = z.object({ doc: editDocSchema.optional() }).parse(await req.json().catch(() => ({})));
    return ok({ render: await renderEditor((await ctx.params).runId, doc) });
  });
