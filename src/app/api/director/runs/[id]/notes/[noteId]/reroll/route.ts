import { guard, ok } from "@/lib/api";
import { ensureBooted } from "@/lib/boot";
import { rerollFromNote } from "@/lib/director/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Step 9: re-make the noted shot (see RerollMode) and re-stitch the ad. */
export const POST = (req: Request, ctx: { params: Promise<{ id: string; noteId: string }> }) =>
  guard(async () => {
    ensureBooted();
    const { id, noteId } = await ctx.params;
    const body = await req.json().catch(() => ({}));
    // mode: "keyframe" | "video" | "video-no-keyframe" (redoKeyframe: true is the older spelling of "keyframe")
    const mode = ["keyframe", "video", "video-no-keyframe"].includes(body?.mode) ? body.mode : body?.redoKeyframe ? "keyframe" : "video";
    rerollFromNote(id, noteId, mode);
    return ok({ ok: true });
  });
