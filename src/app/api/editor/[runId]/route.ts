import { z } from "zod";
import { guard, ok } from "@/lib/api";
import { ensureBooted } from "@/lib/boot";
import { getEditor, saveDoc } from "@/lib/editor/service";
import { editDocSchema } from "@/lib/editor/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The run's editor project: document, media bin (the run's takes + uploads) and renders. */
export const GET = (_req: Request, ctx: { params: Promise<{ runId: string }> }) =>
  guard(async () => {
    ensureBooted();
    return ok(getEditor((await ctx.params).runId));
  });

/** Saves the document (no render). */
export const PUT = (req: Request, ctx: { params: Promise<{ runId: string }> }) =>
  guard(async () => {
    ensureBooted();
    const { doc } = z.object({ doc: editDocSchema }).parse(await req.json());
    return ok({ doc: saveDoc((await ctx.params).runId, doc) });
  });
