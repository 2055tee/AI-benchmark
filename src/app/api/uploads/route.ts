import { guard, ok } from "@/lib/api";
import { saveMedia } from "@/lib/media";
import { ALLOWED_UPLOAD_MIME, MAX_UPLOAD_BYTES } from "@/lib/pipeline/assets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Saves one uploaded image (form field "file") to data/media. The brief then refers to it by name. */
export const POST = (req: Request) =>
  guard(async () => {
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return ok({ error: "No file in the upload" }, 400);
    if (!ALLOWED_UPLOAD_MIME.includes(file.type)) return ok({ error: "Use a PNG, JPG or WebP image" }, 400);
    if (file.size > MAX_UPLOAD_BYTES) return ok({ error: "Image is larger than 10 MB" }, 400);
    const bytes = Buffer.from(await file.arrayBuffer());
    const path = saveMedia(bytes, file.type);
    return ok({ path, mime: file.type, url: `/api/media/${path}` }, 201);
  });
