import { guard, ok } from "@/lib/api";
import { detectGrid, splitGrid } from "@/lib/grid";
import { MIME_BY_EXT, mediaPath } from "@/lib/media";
import fs from "node:fs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Splits an uploaded sheet of product views (one image with several views in a grid) into one image per view.
 * Body: { path } (a name in data/media). Returns { rows: [3, 3], tiles: [{ path, mime }] }, or { rows: null, tiles: [] }
 * when the image is one picture. Free: ffmpeg only, no AI.
 */
export const POST = (req: Request) =>
  guard(async () => {
    const body = (await req.json().catch(() => ({}))) as { path?: unknown };
    if (typeof body.path !== "string" || !body.path) return ok({ error: "path is required" }, 400);
    let file: string;
    try {
      file = mediaPath(body.path);
    } catch {
      return ok({ error: "bad path" }, 400);
    }
    if (!fs.existsSync(file)) return ok({ error: "image not found" }, 404);
    const grid = detectGrid(body.path);
    if (!grid) return ok({ rows: null, tiles: [] });
    const ext = body.path.split(".").pop()?.toLowerCase() ?? "";
    const mime = MIME_BY_EXT[ext] ?? "image/png";
    const tiles = splitGrid(body.path, grid).map((p) => ({ path: p, mime }));
    return ok({ rows: grid.rows, tiles });
  });
