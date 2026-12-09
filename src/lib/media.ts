import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import ffmpeg from "fluent-ffmpeg";
import { mediaDir } from "@/lib/db/client";

const EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "audio/ogg": "ogg",
  "audio/flac": "flac",
};
export const MIME_BY_EXT: Record<string, string> = Object.fromEntries(Object.entries(EXT).map(([m, e]) => [e, m]));

export function saveMedia(bytes: Buffer, mime: string): string {
  const name = `${randomUUID()}.${EXT[mime] ?? "bin"}`;
  fs.writeFileSync(path.join(mediaDir(), name), bytes);
  return name;
}

export function mediaPath(rel: string): string {
  const full = path.resolve(mediaDir(), rel);
  if (!full.startsWith(path.resolve(mediaDir()) + path.sep)) throw new Error("bad media path");
  return full;
}

let cachedFfmpeg: string | null | undefined;

/** Locate ffmpeg: FFMPEG_PATH, PATH, then the usual winget/choco/scoop locations on Windows. */
export function findFfmpeg(): string | null {
  if (cachedFfmpeg !== undefined) return cachedFfmpeg;
  const candidates: string[] = [];
  if (process.env.FFMPEG_PATH) candidates.push(process.env.FFMPEG_PATH);
  candidates.push("ffmpeg");
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA;
    if (local) {
      const pk = path.join(local, "Microsoft", "WinGet", "Packages");
      try {
        for (const d of fs.readdirSync(pk)) {
          if (!/ffmpeg/i.test(d)) continue;
          const sub = path.join(pk, d);
          for (const s of fs.readdirSync(sub)) candidates.push(path.join(sub, s, "bin", "ffmpeg.exe"));
        }
      } catch {
        /* none */
      }
    }
    candidates.push("C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe");
  }
  for (const c of candidates) {
    try {
      const r = spawnSync(c, ["-version"], { timeout: 5000 });
      if (r.status === 0) return (cachedFfmpeg = c);
    } catch {
      /* try next */
    }
  }
  return (cachedFfmpeg = null);
}

export function resetFfmpegCache() {
  cachedFfmpeg = undefined;
}

/** Stitch clips with ffmpeg. Returns the saved media name, or null when ffmpeg is unavailable/fails. */
export async function stitchClips(clipNames: string[]): Promise<string | null> {
  const bin = findFfmpeg();
  if (!bin || clipNames.length === 0) return null;
  if (clipNames.length === 1) return clipNames[0];
  ffmpeg.setFfmpegPath(bin);
  const list = path.join(mediaDir(), `${randomUUID()}.txt`);
  fs.writeFileSync(list, clipNames.map((n) => `file '${mediaPath(n).replace(/\\/g, "/")}'`).join("\n"));
  const outName = `${randomUUID()}.mp4`;
  const out = path.join(mediaDir(), outName);
  // 1) stream copy; 2) re-encode keeping audio; 3) re-encode without audio (clips without a sound track)
  const MODES = {
    copy: ["-c copy", "-movflags +faststart"],
    reencode: ["-c:v libx264", "-pix_fmt yuv420p", "-c:a aac", "-movflags +faststart"],
    silent: ["-c:v libx264", "-pix_fmt yuv420p", "-movflags +faststart", "-an"],
  } as const;
  const run = (mode: keyof typeof MODES) =>
    new Promise<void>((resolve, reject) => {
      const cmd = ffmpeg().input(list).inputOptions(["-f concat", "-safe 0"]);
      cmd
        .outputOptions([...MODES[mode]])
        .on("end", () => resolve())
        .on("error", (e: Error) => reject(e))
        .save(out);
    });
  try {
    try {
      await run("copy");
    } catch {
      try {
        await run("reencode");
      } catch {
        await run("silent");
      }
    }
    return outName;
  } catch {
    return null;
  } finally {
    fs.rmSync(list, { force: true });
  }
}
