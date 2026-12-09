import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { mediaDir } from "@/lib/db/client";
import { findFfmpeg, mediaPath } from "@/lib/media";
import { probeVideo, readLogo } from "@/lib/endcard";
import type { AssetImage, Brief } from "@/lib/pipeline/types";
import type { CutType, Grade } from "./schemas";
import type { NoteBox } from "./types";
import { PACKSHOT_SEC } from "./script";

/**
 * The colour grade filters (ffmpeg). Mild on purpose: they unify takes from different generations
 * without looking processed.
 */
export const GRADE_FILTER: Record<Grade, string> = {
  neutral: "eq=contrast=1.03:saturation=1.02",
  warm: "colorbalance=rs=0.04:gs=0.01:bs=-0.05:rm=0.03:bm=-0.03:rh=0.02:bh=-0.02,eq=contrast=1.05:saturation=1.06",
  cool: "colorbalance=rs=-0.03:bs=0.04:rm=-0.02:bm=0.03,eq=contrast=1.07:saturation=1.03",
  punchy: "eq=contrast=1.12:saturation=1.12:gamma=0.98",
  soft: "eq=contrast=0.95:saturation=0.92:brightness=0.015",
};

/**
 * Step 8: joins the shot clips with the cuts the director planned.
 * cut_on_action, match_cut, insert and hard_cut are plain cuts: they work because of what the shots
 * show (written in steps 1 and 4). dissolve and whip_pan are made here with ffmpeg crossfades.
 */
export const TRANSITION: Record<CutType, { xfade: string; seconds: number } | null> = {
  dissolve: { xfade: "fade", seconds: 0.5 },
  whip_pan: { xfade: "hblur", seconds: 0.25 },
  cut_on_action: null,
  match_cut: null,
  insert: null,
  hard_cut: null,
  none: null,
};

export const FRAME_SIZE: Record<string, { w: number; h: number }> = {
  "16:9": { w: 1280, h: 720 },
  "9:16": { w: 720, h: 1280 },
  "1:1": { w: 720, h: 720 },
};

function run(bin: string, args: string[], timeoutMs = 180_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, ["-hide_banner", "-loglevel", "error", "-y", ...args], { windowsHide: true });
    let err = "";
    p.stderr.on("data", (d) => (err += String(d)));
    const t = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.on("error", (e) => {
      clearTimeout(t);
      reject(e);
    });
    p.on("close", (code) => {
      clearTimeout(t);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited ${code}: ${err.slice(-400)} [args: ${args.slice(0, 40).join(" ").slice(0, 600)}]`));
    });
  });
}

export interface StitchClip {
  /** media name in data/media */
  name: string;
  /** cut from this clip into the next */
  cutToNext: CutType;
  /** the part kept on screen: start (s) and length (s); the whole clip when absent */
  trimIn?: number;
  trimSec?: number;
}

/** Builds the filter graph that joins N normalized inputs ([i:v] / [i:a]) with plain cuts or crossfades. */
export function transitionGraph(durations: number[], cuts: CutType[]): { graph: string; total: number; used: string[] } {
  // every stream on one timebase: xfade refuses inputs whose timebases differ (e.g. after a concat)
  const parts: string[] = durations.map((_, i) => `[${i}:v]settb=AVTB,setpts=PTS-STARTPTS[pv${i}];[${i}:a]asetpts=PTS-STARTPTS[pa${i}]`);
  let v = "[pv0]";
  let a = "[pa0]";
  let total = durations[0];
  const used: string[] = [];
  for (let i = 1; i < durations.length; i++) {
    const t = TRANSITION[cuts[i - 1]];
    const ov = `[v${i}]`;
    const oa = `[a${i}]`;
    const d = t ? Math.min(t.seconds, durations[i] / 2, total / 2) : 0;
    if (t && d > 0.05) {
      parts.push(`${v}[pv${i}]xfade=transition=${t.xfade}:duration=${d.toFixed(2)}:offset=${(total - d).toFixed(3)},settb=AVTB${ov}`);
      parts.push(`${a}[pa${i}]acrossfade=d=${d.toFixed(2)}${oa}`);
      total += durations[i] - d;
      used.push(`${cuts[i - 1]} (${t.xfade} ${d.toFixed(2)} s)`);
    } else {
      parts.push(`${v}${a}[pv${i}][pa${i}]concat=n=2:v=1:a=1[cv${i}]${oa};[cv${i}]settb=AVTB${ov}`);
      total += durations[i];
      used.push(cuts[i - 1] === "none" ? "hard_cut" : cuts[i - 1]);
    }
    v = ov;
    a = oa;
  }
  return { graph: parts.join(";"), total, used: [v, a, ...used] };
}

/**
 * Returns the stitched ad's media name and the transitions used, or null when ffmpeg is missing.
 * Each clip is first trimmed to the part the director keeps on screen, then normalized (same size, 24 fps, stereo 48 kHz; silent audio when a clip has none),
 * so crossfades work across clips from different models.
 */
export async function stitchWithCuts(clips: StitchClip[], aspectRatio: string, grade?: Grade): Promise<{ name: string; transitions: string[]; seconds: number } | null> {
  const bin = findFfmpeg();
  if (!bin || !clips.length) return null;
  const { w, h } = FRAME_SIZE[aspectRatio] ?? FRAME_SIZE["16:9"];
  const tmp: string[] = [];
  try {
    const norm: string[] = [];
    const durations: number[] = [];
    for (const c of clips) {
      const src = mediaPath(c.name);
      const probe = probeVideo(bin, src);
      if (!probe) throw new Error(`cannot read clip ${c.name}`);
      const out = path.join(mediaDir(), `${randomUUID()}.norm.mp4`);
      tmp.push(out);
      // fill the frame and crop the overflow: clips that follow a 3:2 keyframe must not get black bars
      const vf = `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1,fps=24${grade ? `,${GRADE_FILTER[grade] ?? ""}` : ""},format=yuv420p`;
      // fit the window inside the clip actually delivered (a model may return a shorter clip than asked)
      let trim: string[] = [];
      let outLen: string[] = [];
      if (c.trimSec && c.trimSec > 0 && probe.duration > 0) {
        const len = Math.min(c.trimSec, probe.duration);
        const start = Math.max(0, Math.min(c.trimIn ?? 0, probe.duration - len));
        trim = ["-ss", start.toFixed(2), "-t", len.toFixed(2)];
        outLen = ["-t", len.toFixed(2)];
      }
      // tiny audio fades at both ends remove the click of a hard cut between two different sound tracks
      const clipLen = outLen.length ? Number(outLen[1]) : probe.duration;
      const af = `aresample=48000,aformat=channel_layouts=stereo,afade=t=in:d=0.04${clipLen > 0.2 ? `,afade=t=out:st=${(clipLen - 0.06).toFixed(2)}:d=0.06` : ""}`;
      const args = probe.hasAudio
        ? [...trim, "-i", src, "-vf", vf, "-af", af, "-c:v", "libx264", "-preset", "veryfast", "-c:a", "aac", ...outLen, out]
        : [...trim, "-i", src, "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-vf", vf, "-map", "0:v", "-map", "1:a", "-shortest", "-c:v", "libx264", "-preset", "veryfast", "-c:a", "aac", ...outLen, out];
      await run(bin, args);
      norm.push(out);
      durations.push(probeVideo(bin, out)?.duration || probe.duration || 4);
    }
    const name = `${randomUUID()}.mp4`;
    const dest = path.join(mediaDir(), name);
    if (norm.length === 1) {
      fs.copyFileSync(norm[0], dest);
      return { name, transitions: [], seconds: durations[0] };
    }
    const { graph, total, used } = transitionGraph(
      durations,
      clips.map((c) => c.cutToNext),
    );
    const [vOut, aOut, ...transitions] = used;
    await run(bin, [...norm.flatMap((n) => ["-i", n]), "-filter_complex", graph, "-map", vOut, "-map", aOut, "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart", dest]);
    return { name, transitions, seconds: total };
  } finally {
    for (const f of tmp) fs.rmSync(f, { force: true });
  }
}

// ------------------------------------------------------------------ closing product shot from the client's photo

/** A product photo must be at least this wide for the closing shot: a smaller one looks soft on a 1280 px frame. */
export const PACKSHOT_MIN_WIDTH = 1000;

/** Width and height of an image in data/media; null when ffmpeg is missing or cannot read it. */
export function imageSize(name: string): { width: number; height: number } | null {
  const bin = findFfmpeg();
  if (!bin) return null;
  const p = probeVideo(bin, mediaPath(name));
  return p ? { width: p.width, height: p.height } : null;
}

/**
 * The client's product photo for the closing product shot, or null: the first product photo of the brief,
 * when it is at least PACKSHOT_MIN_WIDTH wide. Decided once, when a Director run starts (it changes the shots' length budget).
 */
export function packshotPhoto(brief: Brief): AssetImage | null {
  const img = brief.assets?.product?.images?.[0];
  if (!img) return null;
  const size = imageSize(img.path);
  return size && size.width >= PACKSHOT_MIN_WIDTH ? { path: img.path, mime: img.mime } : null;
}

/**
 * Appends the closing product shot to the stitched ad: the client's real photo (never generated), a slow
 * push-in over `seconds`, graded like the ad, entered with a short dissolve from the last shot; its sound is
 * the last shot's sound fading out. Returns the new media name. Throws with a readable reason when it cannot.
 */
export async function appendPackshot(videoName: string, photo: AssetImage, grade?: Grade, seconds = PACKSHOT_SEC): Promise<string> {
  const bin = findFfmpeg();
  if (!bin) throw new Error("ffmpeg is not installed");
  const video = probeVideo(bin, mediaPath(videoName));
  if (!video) throw new Error("could not read the stitched video");
  const src = mediaPath(photo.path);
  if (!fs.existsSync(src)) throw new Error("the product photo is missing from data/media");
  const W = video.width - (video.width % 2);
  const H = video.height - (video.height % 2);
  const fps = Math.round(video.fps) || 24;
  const fade = Math.min(0.4, video.duration / 2);
  // a photo close to the frame's shape fills it (a little is cropped); any other photo sits whole on a blurred,
  // enlarged copy of itself (a studio shot on white gets a white frame, a scene photo a soft version of its scene)
  const aspect = readLogo(bin, src)?.aspect ?? W / H;
  const fill = Math.abs(aspect / (W / H) - 1) < 0.2;
  const cover = `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1`;
  const place = fill
    ? `[1:v]${cover}[pl]`
    : `[1:v]split[p1][p2];[p1]${cover},gblur=sigma=40,eq=brightness=-0.03[pbg];[p2]scale=${W}:${H}:force_original_aspect_ratio=decrease,setsar=1[pfg];[pbg][pfg]overlay=(W-w)/2:(H-h)/2[pl]`;
  const frames = Math.round(seconds * fps);
  // the push-in runs on a 3x frame so it moves smoothly instead of stepping a pixel at a time
  const push = `scale=${W * 3}:${H * 3},zoompan=z='1+0.06*on/${frames}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${W}x${H}:fps=${fps}`;
  const f = [
    // the stitched ad already starts at 0; resetting its timestamps here shortens some files
    `[0:v]scale=${W}:${H},setsar=1,fps=${fps},settb=AVTB,format=yuv420p[v0]`,
    place,
    `[pl]${push}${grade ? `,${GRADE_FILTER[grade] ?? ""}` : ""},format=yuv420p,settb=AVTB,setpts=PTS-STARTPTS[ps]`,
    `[v0][ps]xfade=transition=fade:duration=${fade.toFixed(2)}:offset=${(video.duration - fade).toFixed(3)}[v]`,
    video.hasAudio ? `[0:a]aresample=48000,aformat=channel_layouts=stereo[a0]` : `anullsrc=r=48000:cl=stereo,atrim=duration=${video.duration.toFixed(3)}[a0]`,
    `anullsrc=r=48000:cl=stereo,atrim=duration=${seconds}[a1]`,
    `[a0][a1]acrossfade=d=${fade.toFixed(2)}[a]`,
  ];
  const name = `${randomUUID()}.mp4`;
  await run(bin, [
    "-i", mediaPath(videoName),
    "-framerate", String(fps), "-loop", "1", "-t", String(seconds), "-i", src,
    "-filter_complex", f.join(";"),
    "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart",
    path.join(mediaDir(), name),
  ]);
  return name;
}

/**
 * Frames of a clip for the editor to look at: `fps` frames per second, small, with their times.
 * Returns [] when ffmpeg is missing or the clip cannot be read.
 */
export async function clipFrames(name: string, fps = 4, width = 320): Promise<{ t: number; bytes: Buffer }[]> {
  const bin = findFfmpeg();
  if (!bin) return [];
  const dir = path.join(mediaDir(), `${randomUUID()}.frames`);
  fs.mkdirSync(dir, { recursive: true });
  try {
    await run(bin, ["-i", mediaPath(name), "-vf", `fps=${fps},scale=${width}:-2`, "-frames:v", "64", path.join(dir, "f%03d.jpg")]);
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".jpg"))
      .sort()
      // with the fps filter, frame k (0-based) shows the clip at about (k + 0.5) / fps seconds
      .map((f, i) => ({ t: (i + 0.5) / fps, bytes: fs.readFileSync(path.join(dir, f)) }));
  } catch {
    return [];
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * One frame of a clip at `t` seconds, with the reviewer's box drawn in red, saved to data/media (JPEG).
 * It shows the checker what was wrong in the last version. Returns the media name, or null when ffmpeg cannot.
 */
export function markedFrame(clipName: string, t: number, box?: NoteBox): string | null {
  const bin = findFfmpeg();
  if (!bin || !fs.existsSync(mediaPath(clipName))) return null;
  const f = (v: number) => Math.min(1, Math.max(0, v)).toFixed(4);
  const draw = box ? `,drawbox=x=iw*${f(box.x)}:y=ih*${f(box.y)}:w=iw*${f(box.w)}:h=ih*${f(box.h)}:color=red:t=6` : "";
  const name = `${randomUUID()}.jpg`;
  const r = spawnSync(bin, ["-hide_banner", "-loglevel", "error", "-y", "-ss", Math.max(0, t).toFixed(2), "-i", mediaPath(clipName), "-frames:v", "1", "-vf", `scale=960:-2${draw}`, "-q:v", "3", path.join(mediaDir(), name)], {
    timeout: 20_000,
    windowsHide: true,
  });
  return r.status === 0 && fs.existsSync(path.join(mediaDir(), name)) ? name : null;
}
