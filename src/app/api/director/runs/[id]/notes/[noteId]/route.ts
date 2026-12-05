import { guard, ok } from "@/lib/api";
import { deleteNote } from "@/lib/director/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const DELETE = (_req: Request, ctx: { params: Promise<{ id: string; noteId: string }> }) =>
  guard(async () => {
    const { id, noteId } = await ctx.params;
    deleteNote(id, noteId);
    return ok({ ok: true });
  });
