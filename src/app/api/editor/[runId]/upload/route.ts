import { guard, ok } from "@/lib/api";
import { ensureBooted } from "@/lib/boot";
import { saveMedia } from "@/lib/media";
import { addToBin } from "@/lib/editor/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const AUDIO = ["audio/mpeg", "audio/wav", "audio/x-wav", "audio/wave", "audio/mp4", "audio/x-m4a", "audio/aac", "audio/ogg", "audio/flac"];
const VIDEO = ["video/mp4", "video/webm", "video/quicktime"];
const MAX_BYTES = 200 * 1024 * 1024;
/** browsers name some types differently; store them under one extension */
const CANON: Record<string, string> = { "audio/x-wav": "audio/wav", "audio/wave": "audio/wav", "audio/x-m4a": "audio/mp4" };

/** Adds an uploaded music track or video clip (form field "file") to the project's media bin. */
export const POST = (req: Request, ctx: { params: Promise<{ runId: string }> }) =>
  guard(async () => {
    ensureBooted();
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return ok({ error: "No file in the upload" }, 400);
    const kind = AUDIO.includes(file.type) ? "audio" : VIDEO.includes(file.type) ? "video" : null;
    if (!kind) return ok({ error: "Use an MP3, WAV, M4A, OGG or FLAC track, or an MP4, WebM or MOV clip" }, 400);
    if (file.size > MAX_BYTES) return ok({ error: "The file is larger than 200 MB" }, 400);
    const path = saveMedia(Buffer.from(await file.arrayBuffer()), CANON[file.type] ?? file.type);
    return ok({ item: addToBin((await ctx.params).runId, { path, kind, name: file.name || path }) }, 201);
  });
