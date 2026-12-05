"use client";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Volume2, VolumeX } from "lucide-react";
import { castOf } from "@/lib/pipeline/cast";

const SOLO_EVENT = "adpipe:video-sound-solo";

export interface PlayerController {
  duration: () => number;
  time: () => number;
  seek: (t: number) => void;
  play: () => void;
  pause: () => void;
}

const Chips = ({ items }: { items?: string[] }) => (
  <span className="inline-flex flex-wrap gap-1">{(items ?? []).map((x, i) => <span key={i} className="chip border-line bg-panel2 text-slate-300">{x}</span>)}</span>
);
const KV = ({ k, children }: { k: string; children: React.ReactNode }) => (
  <div className="grid grid-cols-[84px_1fr] gap-2 py-0.5"><dt className="text-xs text-muted">{k}</dt><dd className="min-w-0 break-words text-sm text-slate-200">{children}</dd></div>
);

export function ShotTable({ shots, fields }: { shots: any[]; fields: [string, string][] }) {
  return (
    <div className="space-y-2">
      {(shots ?? []).map((s) => (
        <div key={s.shotId} className="rounded-lg border border-line bg-bg/50 p-2.5">
          <div className="mb-1 text-xs font-semibold text-accent">Shot {s.shotId}</div>
          <dl>{fields.map(([k, label]) => <KV key={k} k={label}>{s[k]}</KV>)}</dl>
        </div>
      ))}
    </div>
  );
}

export function TextOutput({ stage, out }: { stage: string; out: any }) {
  if (!out) return null;
  switch (stage) {
    case "script":
      return (
        <div className="space-y-2">
          <div className="text-sm font-semibold text-white">{out.title}</div>
          <p className="text-sm text-slate-300">{out.logline}</p>
          <p className="rounded-lg bg-bg/60 p-2 text-sm italic text-slate-300">“{out.voiceover}”</p>
          <ol className="space-y-1.5">
            {out.shots?.map((s: any) => (
              <li key={s.id} className="rounded-lg border border-line bg-bg/50 p-2 text-sm"><span className="mr-1.5 text-xs font-semibold text-accent">{s.id} · {s.beat} · {s.durationSec}s</span><span className="text-slate-300">{s.description}</span></li>
            ))}
          </ol>
        </div>
      );
    case "character":
      return (
        <div className="space-y-2">
          {castOf(out).map((c) => (
            <div key={c.id} className="rounded-lg border border-line bg-bg/50 p-2.5">
              <div className="mb-1 text-xs font-semibold text-accent">{c.id} · {c.name} · {c.role}</div>
              <dl>
                <KV k="Look">{c.appearance}</KV><KV k="Wardrobe">{c.wardrobe}</KV><KV k="Personality">{c.personality}</KV>
                <KV k="Tokens"><Chips items={c.consistencyTokens} /></KV>
              </dl>
            </div>
          ))}
        </div>
      );
    case "scene":
      return (
        <dl>
          <KV k="Location">{out.location}</KV><KV k="Time">{out.timeOfDay}</KV><KV k="Mood">{out.mood}</KV>
          <KV k="Props"><Chips items={out.props} /></KV><KV k="Palette"><Chips items={out.palette} /></KV>
          {Array.isArray(out.locations) && out.locations.map((l: any) => (
            <KV key={l.id} k={`${l.id} · shots ${(l.shots ?? []).join(", ")}`}><span className="font-semibold">{l.name}.</span> {l.description}</KV>
          ))}
        </dl>
      );
    case "actions":
      return <ShotTable shots={(out.shots ?? []).map((s: any) => ({ ...s, castText: Array.isArray(s.characters) ? (s.characters.length ? s.characters.join(", ") : "no people") : "—" }))} fields={[["castText", "In shot"], ["action", "Action"], ["blocking", "Blocking"]]} />;
    case "lighting":
      return <ShotTable shots={out.shots} fields={[["setup", "Setup"], ["keyLight", "Key"], ["colorTemp", "Colour"], ["mood", "Mood"]]} />;
    case "camera":
      return <ShotTable shots={out.shots} fields={[["angle", "Angle"], ["lens", "Lens"], ["movement", "Move"], ["framing", "Framing"]]} />;
    default:
      return <pre className="whitespace-pre-wrap text-xs">{JSON.stringify(out, null, 2)}</pre>;
  }
}

export function ImageGrid({ images, single }: { images: { id: string; url: string; shotId: string | null; meta?: { label?: string; provided?: boolean; uploadReferences?: number } | null }[]; single?: boolean }) {
  if (!images.length) return <p className="text-xs text-muted">No image.</p>;
  return (
    <div className={`grid gap-2 ${single ? "grid-cols-1" : "grid-cols-2"}`}>
      {images.map((im) => (
        <figure key={im.id} className="relative overflow-hidden rounded-lg border border-line bg-bg">
          {im.meta?.provided && <span className="chip absolute left-1.5 top-1.5 border-sky-700 bg-black/70 text-sky-200" data-testid="provided-badge">Your image</span>}
          {!im.meta?.provided && !!im.meta?.uploadReferences && <span className="chip absolute left-1.5 top-1.5 border-violet-700 bg-black/70 text-violet-200" data-testid="from-upload-badge">From your photo</span>}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={im.url} alt={im.meta?.label ? `Character sheet: ${im.meta.label}` : im.shotId ? `Keyframe for shot ${im.shotId}` : "Character sheet"} className="block h-auto w-full" />
          {(im.meta?.label || im.shotId) && <figcaption className="px-2 py-1 text-[11px] text-muted">{im.meta?.label ? `${im.shotId} · ${im.meta.label}` : `shot ${im.shotId}`}</figcaption>}
        </figure>
      ))}
    </div>
  );
}

interface VideoArt { id: string; url: string; kind: string; shotId: string | null; meta?: { seconds?: number } | null }

/**
 * One column's video. Plays the stitched file when ffmpeg produced one, otherwise the clips
 * back to back. Exposes a controller so ONE shared control bar can drive every column.
 */
export const ColumnVideo = forwardRef<PlayerController, { artifacts: VideoArt[]; onReady: () => void }>(function ColumnVideo({ artifacts, onReady }, ref) {
  const final = artifacts.find((a) => a.kind === "video_final");
  const clips = artifacts.filter((a) => a.kind === "video");
  const playlist: VideoArt[] = final ? [final] : clips;
  const [idx, setIdx] = useState(0);
  const el = useRef<HTMLVideoElement>(null);
  const durations = useRef<number[]>([]);
  const playing = useRef(false);
  const pendingSeek = useRef<number | null>(null);
  // Sound is off by default (columns play together). Turning one column's sound on mutes the others.
  const [sound, setSound] = useState(false);
  const soloId = playlist[0]?.id ?? "";
  useEffect(() => {
    const onSolo = (e: Event) => { if ((e as CustomEvent<string>).detail !== soloId) setSound(false); };
    window.addEventListener(SOLO_EVENT, onSolo);
    return () => window.removeEventListener(SOLO_EVENT, onSolo);
  }, [soloId]);
  const toggleSound = () => {
    const next = !sound;
    setSound(next);
    if (next) window.dispatchEvent(new CustomEvent(SOLO_EVENT, { detail: soloId }));
  };

  const clipDur = (i: number) => durations.current[i] ?? playlist[i]?.meta?.seconds ?? 0;
  const total = useCallback(() => playlist.reduce((a, _, i) => a + clipDur(i), 0), [playlist]); // eslint-disable-line react-hooks/exhaustive-deps

  useImperativeHandle(ref, () => ({
    duration: total,
    time: () => { let t = 0; for (let i = 0; i < idx; i++) t += clipDur(i); return t + (el.current?.currentTime ?? 0); },
    seek: (t: number) => {
      let acc = 0;
      for (let i = 0; i < playlist.length; i++) {
        const d = clipDur(i) || 1e9;
        if (t < acc + d || i === playlist.length - 1) {
          const off = Math.max(0, Math.min(t - acc, d));
          if (i === idx && el.current) el.current.currentTime = off;
          else { pendingSeek.current = off; setIdx(i); }
          return;
        }
        acc += d;
      }
    },
    play: () => { playing.current = true; el.current?.play().catch(() => {}); },
    pause: () => { playing.current = false; el.current?.pause(); },
  }));

  if (!playlist.length) return <p className="text-xs text-muted">No video.</p>;
  const cur = playlist[Math.min(idx, playlist.length - 1)];
  return (
    <div>
      <video
        ref={el}
        key={cur.id}
        src={cur.url}
        muted={!sound}
        playsInline
        preload="auto"
        className="block aspect-video w-full rounded-lg border border-line bg-black object-contain"
        aria-label="Generated video"
        onLoadedMetadata={(e) => {
          durations.current[idx] = (e.target as HTMLVideoElement).duration;
          if (pendingSeek.current != null) { (e.target as HTMLVideoElement).currentTime = pendingSeek.current; pendingSeek.current = null; }
          if (playing.current) (e.target as HTMLVideoElement).play().catch(() => {});
          onReady();
        }}
        onEnded={() => { if (idx < playlist.length - 1) setIdx(idx + 1); }}
      />
      <div className="mt-1 flex items-center justify-between gap-2">
        <p className="text-[11px] text-muted">
          {final ? "Stitched final video" : playlist.length > 1 ? `ffmpeg not available: ${playlist.length} clips play one after another` : "Single clip"}
          {!final && playlist.length > 1 && ` (clip ${idx + 1}/${playlist.length})`}
        </p>
        <button type="button" className={`btn btn-sm ${sound ? "btn-primary" : ""}`} onClick={toggleSound} aria-pressed={sound} aria-label={sound ? "Mute this video" : "Turn on sound for this video"} title="Only one video plays sound at a time">
          {sound ? <Volume2 size={13} /> : <VolumeX size={13} />} {sound ? "Sound on" : "Sound off"}
        </button>
      </div>
    </div>
  );
});

/** The single shared play / pause / scrub bar. */
export function SyncBar({ controllers, version }: { controllers: React.MutableRefObject<Map<string, PlayerController>>; version: number }) {
  const [playing, setPlaying] = useState(false);
  const [t, setT] = useState(0);
  const [dur, setDur] = useState(0);
  const raf = useRef<number | null>(null);

  const measure = useCallback(() => {
    const all = [...controllers.current.values()];
    setDur(all.reduce((m, c) => Math.max(m, c.duration()), 0));
    return all;
  }, [controllers]);
  useEffect(() => { measure(); }, [version, measure]);

  useEffect(() => {
    if (!playing) return;
    const loop = () => {
      const all = measure();
      const now = all.reduce((m, c) => Math.max(m, c.time()), 0);
      setT(now);
      const d = all.reduce((m, c) => Math.max(m, c.duration()), 0);
      if (d > 0 && now >= d - 0.05) { all.forEach((c) => c.pause()); setPlaying(false); return; }
      raf.current = requestAnimationFrame(loop);
    };
    raf.current = requestAnimationFrame(loop);
    return () => { if (raf.current) cancelAnimationFrame(raf.current); };
  }, [playing, measure]);

  const toggle = () => {
    const all = [...controllers.current.values()];
    if (playing) { all.forEach((c) => c.pause()); setPlaying(false); }
    else { if (dur > 0 && t >= dur - 0.05) { all.forEach((c) => c.seek(0)); setT(0); } all.forEach((c) => c.play()); setPlaying(true); }
  };
  const scrub = (v: number) => { setT(v); controllers.current.forEach((c) => c.seek(v)); };
  const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

  return (
    <div className="flex items-center gap-3 rounded-xl border border-line bg-panel/95 px-4 py-2.5 backdrop-blur" role="group" aria-label="Synced video controls">
      <button className="btn btn-primary btn-sm w-20" onClick={toggle} disabled={dur === 0} data-testid="sync-play">{playing ? "Pause" : "Play all"}</button>
      <input type="range" aria-label="Scrub all videos" className="h-1.5 flex-1 accent-amber-400" min={0} max={Math.max(dur, 0.1)} step={0.05} value={Math.min(t, dur)} onChange={(e) => scrub(Number(e.target.value))} disabled={dur === 0} />
      <span className="w-24 text-right font-mono text-xs text-muted">{fmt(t)} / {fmt(dur)}</span>
    </div>
  );
}
