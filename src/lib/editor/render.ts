import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mediaDir } from "@/lib/db/client";
import { findFfmpeg, mediaPath } from "@/lib/media";
import { appendEndCard, filterPath, findFont, probeVideo } from "@/lib/endcard";
import { FRAME_SIZE, GRADE_FILTER } from "@/lib/director/stitch";
import { XFADE, clipLen, transitionLen, type EditDoc, type EditText } from "./timeline";

/**
 * Renders an editor document with ffmpeg ($0, no model calls):
 * 1. each clip is trimmed, sped up or slowed down, graded and normalized (same size, 24 fps, stereo 48 kHz);
 * 2. the clips are joined with their transitions, and the text overlays are drawn;
 * 3. the end card is appended;
 * 4. the sound is mixed: the clips' ambience (ducked and muffled at the noise-cancelling moment) under the music.
 */

function run(bin: string, args: string[], timeoutMs = 300_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", ...args], { windowsHide: true });
    let err = "";
    p.stderr.on("data", (d) => (err = (err + String(d)).slice(-3000)));
    const t = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.on("error", (e) => {
      clearTimeout(t);
      reject(e);
    });
    p.on("close", (code) => {
      clearTimeout(t);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited ${code}: ${err.slice(-600)}`));
    });
  });
}

const f2 = (v: number) => v.toFixed(3);

/** The y position of a text overlay. */
function textY(pos: EditText["position"]): string {
  if (pos === "top") return "h*0.08";
  if (pos === "center") return "(h-text_h)/2";
  if (pos === "lower-third") return "h*0.70";
  return "h*0.90-text_h";
}

/** drawtext filters for the overlays (each fades in and out over 0.3 s); the text goes through files, so no escaping. */
export function textFilters(texts: EditText[], H: number, font: string, files: string[]): string[] {
  return texts.map((x, i) => {
    const fade = Math.min(0.3, (x.end - x.start) / 3);
    const alpha = `if(lt(t,${f2(x.start + fade)}),(t-${f2(x.start)})/${f2(fade)},if(gt(t,${f2(x.end - fade)}),(${f2(x.end)}-t)/${f2(fade)},1))`;
    const colour = /^#[0-9a-f]{6}$/i.test(x.color) ? `0x${x.color.slice(1)}` : "white";
    return `drawtext=fontfile='${filterPath(font)}':textfile='${filterPath(files[i])}':fontcolor=${colour}:fontsize=${Math.round(H * x.size)}:x=(w-text_w)/2:y=${textY(x.position)}:shadowcolor=black@0.55:shadowx=2:shadowy=2:enable='between(t,${f2(x.start)},${f2(x.end)})':alpha='${alpha}'`;
  });
}

/**
 * The sound mix (pure, for tests): input 0 is the cut with its ambience, input 1 (when `hasMusic`) the music file.
 * At the noise-cancelling moment the ambience crossfades into a quieter, low-passed copy of itself (what you hear
 * inside closed headphones), and the music rises from `musicBefore` to full.
 */
export function audioMixGraph(doc: Pick<EditDoc, "ambient" | "music" | "anc">, totalSec: number, hasMusic: boolean): string {
  const g: string[] = [];
  const base = `[0:a]aresample=48000,aformat=channel_layouts=stereo,volume=${doc.ambient.volume.toFixed(3)}`;
  const anc = doc.anc;
  if (anc.enabled) {
    const duck = Math.pow(10, -anc.duckDb / 20);
    g.push(`${base},asplit=2[ap][aq]`);
    g.push(`[ap]afade=t=out:st=${f2(anc.at)}:d=${f2(anc.ramp)}[a1]`);
    g.push(`[aq]${anc.muffle ? "lowpass=f=420,lowpass=f=420," : ""}volume=${duck.toFixed(4)},afade=t=in:st=${f2(anc.at)}:d=${f2(anc.ramp)}[a2]`);
    g.push(`[a1][a2]amix=inputs=2:normalize=0:duration=first[amb]`);
  } else {
    g.push(`${base}[amb]`);
  }
  if (!hasMusic) {
    g.push(`[amb]alimiter=limit=0.95[a]`);
    return g.join(";");
  }
  const m = doc.music;
  const gain = anc.enabled
    ? `${m.volume.toFixed(3)}*(${anc.musicBefore.toFixed(3)}+(1-${anc.musicBefore.toFixed(3)})*clip((t-${f2(anc.at)})/${f2(anc.ramp)},0,1))`
    : m.volume.toFixed(3);
  const fades = [m.fadeIn > 0 ? `afade=t=in:st=${f2(m.at)}:d=${f2(m.fadeIn)}` : "", m.fadeOut > 0 ? `afade=t=out:st=${f2(Math.max(0, totalSec - m.fadeOut))}:d=${f2(m.fadeOut)}` : ""].filter(Boolean);
  const delayMs = Math.round(m.at * 1000);
  g.push(
    `[1:a]atrim=start=${f2(m.offset)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo${delayMs > 0 ? `,adelay=${delayMs}:all=1` : ""},apad,atrim=0:${f2(totalSec)},volume='${gain}':eval=frame${fades.length ? `,${fades.join(",")}` : ""}[mus]`,
  );
  g.push(`[amb][mus]amix=inputs=2:normalize=0:duration=first,alimiter=limit=0.95[a]`);
  return g.join(";");
}

/** Renders the document; returns the media name and length of the finished ad. */
export async function renderDoc(doc: EditDoc): Promise<{ path: string; seconds: number }> {
  const bin = findFfmpeg();
  if (!bin) throw new Error("ffmpeg is not installed");
  if (!doc.clips.length) throw new Error("The timeline has no clips");
  const { w: W, h: H } = FRAME_SIZE[doc.aspect] ?? FRAME_SIZE["16:9"];
  const tmp: string[] = [];
  const temp = (ext: string) => {
    const p = path.join(mediaDir(), `${randomUUID()}.edit.${ext}`);
    tmp.push(p);
    return p;
  };
  try {
    // 1. every clip on its own: trim, speed, grade, normalize
    const norm: string[] = [];
    const lens: number[] = [];
    for (const c of doc.clips) {
      const src = mediaPath(c.src);
      const probe = probeVideo(bin, src);
      if (!probe) throw new Error(`Cannot read the clip ${c.label || c.src}`);
      const len = clipLen(c);
      const grade = doc.grade !== "none" ? `,${GRADE_FILTER[doc.grade]}` : "";
      const vf = `setpts=(PTS-STARTPTS)/${c.speed.toFixed(3)},scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=24${grade},format=yuv420p`;
      const af = `asetpts=PTS-STARTPTS,atempo=${c.speed.toFixed(3)},volume=${c.volume.toFixed(3)},aresample=48000,aformat=channel_layouts=stereo,afade=t=in:d=0.04,afade=t=out:st=${Math.max(0, len - 0.06).toFixed(3)}:d=0.06`;
      const out = temp("mp4");
      const trim = ["-ss", f2(c.in), "-t", f2(c.out - c.in)];
      const args = probe.hasAudio
        ? [...trim, "-i", src, "-vf", vf, "-af", af, "-t", f2(len), "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-c:a", "aac", out]
        : [...trim, "-i", src, "-f", "lavfi", "-t", f2(len), "-i", "anullsrc=r=48000:cl=stereo", "-vf", vf, "-map", "0:v", "-map", "1:a", "-t", f2(len), "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-c:a", "aac", out];
      await run(bin, args);
      norm.push(out);
      lens.push(probeVideo(bin, out)?.duration || len);
    }

    // 2. join with the transitions, then the text overlays
    const parts: string[] = norm.map((_, i) => `[${i}:v]settb=AVTB,setpts=PTS-STARTPTS[pv${i}];[${i}:a]asetpts=PTS-STARTPTS[pa${i}]`);
    let v = "[pv0]";
    let a = "[pa0]";
    let total = lens[0];
    for (let i = 1; i < norm.length; i++) {
      const c = doc.clips[i - 1];
      const d = Math.min(transitionLen(doc.clips, i - 1), lens[i] / 2, total / 2);
      if (c.transition !== "cut" && d > 0.05) {
        parts.push(`${v}[pv${i}]xfade=transition=${XFADE[c.transition]}:duration=${f2(d)}:offset=${f2(total - d)},settb=AVTB[v${i}]`);
        parts.push(`${a}[pa${i}]acrossfade=d=${f2(d)}[a${i}]`);
        total += lens[i] - d;
      } else {
        parts.push(`${v}${a}[pv${i}][pa${i}]concat=n=2:v=1:a=1[cv${i}][a${i}];[cv${i}]settb=AVTB[v${i}]`);
        total += lens[i];
      }
      v = `[v${i}]`;
      a = `[a${i}]`;
    }
    const font = findFont();
    const texts = font ? doc.texts.filter((x) => x.start < total) : [];
    if (texts.length) {
      const files = texts.map((x) => {
        const p = temp("txt");
        fs.writeFileSync(p, x.text, "utf8");
        return p;
      });
      parts.push(`${v}${textFilters(texts, H, font!, files).join(",")}[vt]`);
      v = "[vt]";
    }
    const cutName = path.basename(temp("mp4"));
    await run(bin, [...norm.flatMap((n) => ["-i", n]), "-filter_complex", parts.join(";"), "-map", v, "-map", a, "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-c:a", "aac", path.join(mediaDir(), cutName)]);

    // 3. the end card (text overlays that run past the cut are dropped: the card is drawn on its own)
    let withCard = cutName;
    if (doc.endCard.enabled) {
      withCard = await appendEndCard(cutName, { logoPath: doc.endCard.logoPath, text: doc.endCard.text, seconds: doc.endCard.seconds });
      tmp.push(mediaPath(withCard));
    }

    // 4. the sound mix
    const seconds = probeVideo(bin, mediaPath(withCard))?.duration || total;
    const music = doc.music.path && fs.existsSync(mediaPath(doc.music.path)) ? mediaPath(doc.music.path) : null;
    const name = `${randomUUID()}.mp4`;
    await run(bin, [
      "-i", mediaPath(withCard),
      ...(music ? ["-i", music] : []),
      "-filter_complex", audioMixGraph(doc, seconds, !!music),
      "-map", "0:v", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-t", f2(seconds), "-movflags", "+faststart",
      path.join(mediaDir(), name),
    ]);
    return { path: name, seconds: Math.round(seconds * 100) / 100 };
  } finally {
    for (const f of tmp) fs.rmSync(f, { force: true });
  }
}

/**
 * A strip of small frames across a whole clip (for the timeline blocks), cached next to the clip as
 * `<name>.strip.jpg`. Returns its media name, or null when ffmpeg cannot read the clip.
 */
export async function filmstrip(src: string, frames = 10): Promise<string | null> {
  const bin = findFfmpeg();
  if (!bin) return null;
  const name = `${src.replace(/\.[a-z0-9]+$/i, "")}.strip.jpg`;
  const out = mediaPath(name);
  if (fs.existsSync(out)) return name;
  const probe = probeVideo(bin, mediaPath(src));
  if (!probe?.duration) return null;
  const fps = frames / probe.duration;
  try {
    await run(bin, ["-i", mediaPath(src), "-vf", `fps=${fps.toFixed(4)},scale=-2:90,tile=${frames}x1`, "-frames:v", "1", "-q:v", "5", out], 60_000);
    return fs.existsSync(out) ? name : null;
  } catch {
    return null;
  }
}
