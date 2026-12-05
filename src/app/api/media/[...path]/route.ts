import fs from "node:fs";
import path from "node:path";
import { MIME_BY_EXT, mediaPath } from "@/lib/media";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Serves generated media from data/media with HTTP Range support (needed for video scrubbing). */
export async function GET(req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  const { path: parts } = await ctx.params;
  let file: string;
  try {
    file = mediaPath(parts.join("/"));
  } catch {
    return new Response("Bad path", { status: 400 });
  }
  if (!fs.existsSync(file)) return new Response("Not found", { status: 404 });
  const size = fs.statSync(file).size;
  const mime = MIME_BY_EXT[path.extname(file).slice(1)] ?? "application/octet-stream";
  const range = req.headers.get("range");
  const headers: Record<string, string> = { "Content-Type": mime, "Accept-Ranges": "bytes", "Cache-Control": "public, max-age=31536000, immutable" };
  // ?download=<name> saves the file under that name instead of playing it (the extension comes from the file).
  const dl = new URL(req.url).searchParams.get("download");
  if (dl !== null) {
    const ext = path.extname(file);
    const base = dl.replace(/\.[a-z0-9]{2,4}$/i, "").replace(/[^\w.-]+/g, "_").slice(0, 80) || path.basename(file, ext);
    headers["Content-Disposition"] = `attachment; filename="${base}${ext}"`;
  }
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    if (m) {
      const start = m[1] ? parseInt(m[1], 10) : 0;
      const end = m[2] ? Math.min(parseInt(m[2], 10), size - 1) : size - 1;
      if (start >= size || start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
      const buf = Buffer.alloc(end - start + 1);
      const fd = fs.openSync(file, "r");
      fs.readSync(fd, buf, 0, buf.length, start);
      fs.closeSync(fd);
      return new Response(new Uint8Array(buf), { status: 206, headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(buf.length) } });
    }
  }
  return new Response(new Uint8Array(fs.readFileSync(file)), { headers: { ...headers, "Content-Length": String(size) } });
}
