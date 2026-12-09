import { guard, ok } from "@/lib/api";
import { deleteNote, updateNote } from "@/lib/director/service";
import { noteEditSchema } from "../../../../schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Edit a note's text, moment and box (only while it is open, or after its re-roll failed). */
export const PATCH = (req: Request, ctx: { params: Promise<{ id: string; noteId: string }> }) =>
  guard(async () => {
    const { id, noteId } = await ctx.params;
    return ok(updateNote(id, noteId, noteEditSchema.parse(await req.json())));
  });

export const DELETE = (_req: Request, ctx: { params: Promise<{ id: string; noteId: string }> }) =>
  guard(async () => {
    const { id, noteId } = await ctx.params;
    deleteNote(id, noteId);
    return ok({ ok: true });
  });
