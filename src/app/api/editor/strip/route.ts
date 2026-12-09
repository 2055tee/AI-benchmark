import fs from "node:fs";
import { mediaPath } from "@/lib/media";
import { filmstrip } from "@/lib/editor/render";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A strip of 10 small frames across a clip (?src=<media name>), for the timeline blocks. Cached in data/media. */
export async function GET(req: Request) {
  const src = new URL(req.url).searchParams.get("src") ?? "";
  if (!/^[\w.-]+$/.test(src)) return new Response("Bad name", { status: 400 });
  try {
    if (!fs.existsSync(mediaPath(src))) return new Response("Not found", { status: 404 });
  } catch {
    return new Response("Bad name", { status: 400 });
  }
  const name = await filmstrip(src);
  if (!name) return new Response("No strip", { status: 404 });
  return new Response(new Uint8Array(fs.readFileSync(mediaPath(name))), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=31536000, immutable" } });
}
