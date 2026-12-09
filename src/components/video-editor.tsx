"use client";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Copy, Download, Film, Headphones, Loader2, Minus, Music, Pause, Play, Plus, Redo2, RotateCcw, Scissors, SkipBack, Trash2, Type, Undo2, Upload, Wand2 } from "lucide-react";
import { api } from "@/lib/client";
import {
  EDIT_GRADES,
  TEXT_POSITIONS,
  TRANSITIONS,
  ambientGain,
  clamp,
  clipAt,
  clipLen,
  layout,
  musicFade,
  musicGain,
  sourceTime,
  splitAt,
  type EditClip,
  type EditDoc,
  type EditText,
  type Placed,
} from "@/lib/editor/timeline";

// ------------------------------------------------------------------ types and helpers

export interface BinItem {
  path: string;
  kind: "video" | "audio";
  name: string;
  seconds?: number;
  source: "take" | "upload";
}
export interface RenderItem {
  version: number;
  path: string;
  seconds: number;
  createdAt: number;
}
export interface EditorData {
  run: { id: string; name: string; status: string; finalPath: string | null };
  doc: EditDoc;
  bin: BinItem[];
  renders: RenderItem[];
}

type Sel = { kind: "clip" | "text"; id: string } | { kind: "sound" | "music" | "endcard" | "project" };

const media = (p: string) => `/api/media/${p}`;
const strip = (p: string) => `/api/editor/strip?src=${encodeURIComponent(p)}`;
const uid = () => Math.random().toString(36).slice(2, 10);
const fmt = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;
const r2 = (v: number) => Math.round(v * 100) / 100;
const TRANSITION_LABEL: Record<string, string> = { cut: "Cut", dissolve: "Dissolve", fadeblack: "Dip to black", whip: "Whip (blur)", wipe: "Wipe" };
const FPS = 24;

/** Pointer drag on window: reports the horizontal move in pixels; `moved` is true once it passed 3 px. */
function startDrag(e: React.PointerEvent, onMove: (dxPx: number, ev: PointerEvent) => void, onEnd?: (moved: boolean, ev: PointerEvent) => void) {
  e.stopPropagation();
  e.preventDefault();
  const x0 = e.clientX;
  let moved = false;
  const move = (ev: PointerEvent) => {
    const dx = ev.clientX - x0;
    if (Math.abs(dx) > 3) moved = true;
    if (moved) onMove(dx, ev);
  };
  const up = (ev: PointerEvent) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    onEnd?.(moved, ev);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

// ------------------------------------------------------------------ the document with undo / redo

function useHistory(initial: EditDoc) {
  const [doc, setDoc] = useState(initial);
  const past = useRef<EditDoc[]>([]);
  const future = useRef<EditDoc[]>([]);
  const [, force] = useState(0);
  const docRef = useRef(doc);
  docRef.current = doc;
  /** saves the current state as an undo step (call once before a drag) */
  const checkpoint = useCallback(() => {
    past.current = [...past.current.slice(-99), docRef.current];
    future.current = [];
    force((n) => n + 1);
  }, []);
  /** a change that is its own undo step */
  const update = useCallback(
    (fn: (d: EditDoc) => EditDoc) => {
      checkpoint();
      setDoc((d) => fn(d));
    },
    [checkpoint],
  );
  /** a change inside a drag (the drag's checkpoint is its undo step) */
  const live = useCallback((fn: (d: EditDoc) => EditDoc) => setDoc((d) => fn(d)), []);
  const undo = useCallback(() => {
    const prev = past.current.pop();
    if (!prev) return;
    future.current.push(docRef.current);
    setDoc(prev);
  }, []);
  const redo = useCallback(() => {
    const next = future.current.pop();
    if (!next) return;
    past.current.push(docRef.current);
    setDoc(next);
  }, []);
  const replace = useCallback((d: EditDoc) => {
    checkpoint();
    setDoc(d);
  }, [checkpoint]);
  return { doc, update, live, checkpoint, undo, redo, replace, canUndo: past.current.length > 0, canRedo: future.current.length > 0 };
}

// ------------------------------------------------------------------ the editor

export function VideoEditor({ runId, initial }: { runId: string; initial: EditorData }) {
  const { doc, update, live, checkpoint, undo, redo, replace, canUndo, canRedo } = useHistory(initial.doc);
  const [bin, setBin] = useState(initial.bin);
  const [renders, setRenders] = useState(initial.renders);
  const [sel, setSel] = useState<Sel>({ kind: "project" });
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [save, setSave] = useState<"saved" | "saving" | "error">("saved");
  const [rendering, setRendering] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showRender, setShowRender] = useState<RenderItem | null>(initial.renders.at(-1) ?? null);
  const lay = useMemo(() => layout(doc), [doc]);

  // autosave (debounced); the server cleans the document, the editor keeps what the user typed
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    setSave("saving");
    const h = setTimeout(() => {
      api(`/api/editor/${runId}`, { method: "PUT", json: { doc } })
        .then(() => setSave("saved"))
        .catch((e) => {
          setSave("error");
          setError(e.message);
        });
    }, 700);
    return () => clearTimeout(h);
  }, [doc, runId]);

  const seek = useCallback((v: number) => setT(clamp(v, 0, lay.totalSec)), [lay.totalSec]);
  const selClip = sel.kind === "clip" ? doc.clips.find((c) => c.id === sel.id) ?? null : null;
  const selText = sel.kind === "text" ? doc.texts.find((x) => x.id === sel.id) ?? null : null;

  const setClip = (id: string, patch: Partial<EditClip>, record = true) => (record ? update : live)((d) => ({ ...d, clips: d.clips.map((c) => (c.id === id ? { ...c, ...patch } : c)) }));
  const setText = (id: string, patch: Partial<EditText>, record = true) => (record ? update : live)((d) => ({ ...d, texts: d.texts.map((x) => (x.id === id ? { ...x, ...patch } : x)) }));

  const splitHere = useCallback(() => {
    const p = clipAt(lay.placed, t);
    if (!p) return;
    update((d) => ({ ...d, clips: splitAt(d.clips, p.clip.id, t, uid) }));
  }, [lay.placed, t, update]);

  const removeSel = useCallback(() => {
    if (sel.kind === "clip") update((d) => ({ ...d, clips: d.clips.filter((c) => c.id !== sel.id) }));
    else if (sel.kind === "text") update((d) => ({ ...d, texts: d.texts.filter((x) => x.id !== sel.id) }));
    else return;
    setSel({ kind: "project" });
  }, [sel, update]);

  const addText = () => {
    const id = uid();
    const end = Math.min(lay.totalSec, t + 2.5);
    update((d) => ({ ...d, texts: [...d.texts, { id, text: "Your line here", start: r2(Math.max(0, Math.min(t, end - 0.5))), end: r2(end), position: "lower-third", size: 0.065, color: "#ffffff" }] }));
    setSel({ kind: "text", id });
  };

  const addClip = (item: BinItem) => {
    const len = item.seconds || 4;
    const clip: EditClip = { id: uid(), src: item.path, label: item.name.replace(/ \(in the ad\)$/, ""), srcSec: len, in: 0, out: len, speed: 1, volume: 1, transition: "cut", transitionSec: 0.5 };
    update((d) => {
      const at = sel.kind === "clip" ? d.clips.findIndex((c) => c.id === sel.id) + 1 : d.clips.length;
      const clips = [...d.clips];
      clips.splice(at > 0 ? at : clips.length, 0, clip);
      return { ...d, clips };
    });
    setSel({ kind: "clip", id: clip.id });
  };

  const pickMusic = (item: BinItem) => {
    update((d) => ({ ...d, music: { ...d.music, path: item.path, name: item.name } }));
    setSel({ kind: "music" });
  };

  const upload = async (file: File) => {
    setError(null);
    const form = new FormData();
    form.append("file", file);
    try {
      const { item } = await api<{ item: BinItem }>(`/api/editor/${runId}/upload`, { method: "POST", body: form });
      setBin((b) => [...b, item]);
      if (item.kind === "audio" && !doc.music.path) pickMusic(item);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const render = async () => {
    setError(null);
    setRendering(true);
    setPlaying(false);
    try {
      const { render: r } = await api<{ render: RenderItem }>(`/api/editor/${runId}/render`, { method: "POST", json: { doc } });
      setRenders((x) => [...x, r]);
      setShowRender(r);
      setSave("saved");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRendering(false);
    }
  };

  const reset = async () => {
    if (!window.confirm("Put the run's own cut back on the timeline? (Undo can bring your edit back.)")) return;
    try {
      const { doc: d } = await api<{ doc: EditDoc }>(`/api/editor/${runId}/reset`, { method: "POST", json: {} });
      replace(d);
      setSel({ kind: "project" });
      seek(0);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  // keyboard: space, S, Delete, arrows, undo / redo
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === " ") {
        e.preventDefault();
        setPlaying((p) => !p);
      } else if (e.key.toLowerCase() === "s" && !e.ctrlKey && !e.metaKey) splitHere();
      else if (e.key === "Delete" || e.key === "Backspace") removeSel();
      else if (e.key === "ArrowLeft") seek(t - (e.shiftKey ? 1 : 1 / FPS));
      else if (e.key === "ArrowRight") seek(t + (e.shiftKey ? 1 : 1 / FPS));
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [splitHere, removeSel, seek, t, undo, redo]);

  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="video-editor">
      {/* top bar */}
      <div className="flex flex-wrap items-center gap-2">
        <Link href={`/director/${runId}`} className="btn btn-sm">
          <ArrowLeft size={14} /> Run
        </Link>
        <div className="mr-auto min-w-0">
          <h1 className="truncate text-lg font-semibold text-white">{initial.run.name}</h1>
          <p className="text-xs text-muted">
            Video editor · ffmpeg only, every render is $0 · {doc.clips.length} clips · {lay.shotsSec.toFixed(1)} s of shots{doc.endCard.enabled ? ` + ${doc.endCard.seconds} s end card` : ""} = <b className="text-slate-200">{lay.totalSec.toFixed(1)} s</b>
          </p>
        </div>
        <span className={`text-xs ${save === "error" ? "text-red-400" : "text-muted"}`}>{save === "saving" ? "Saving…" : save === "error" ? "Not saved" : "Saved"}</span>
        <button className="btn btn-sm" onClick={undo} disabled={!canUndo} title="Undo (Ctrl+Z)">
          <Undo2 size={14} />
        </button>
        <button className="btn btn-sm" onClick={redo} disabled={!canRedo} title="Redo (Ctrl+Shift+Z)">
          <Redo2 size={14} />
        </button>
        <button className="btn btn-sm" onClick={reset} title="Put the run's own cut back on the timeline">
          <RotateCcw size={14} /> Run&apos;s cut
        </button>
        <button className="btn btn-primary btn-sm" onClick={render} disabled={rendering || !doc.clips.length} data-testid="render">
          {rendering ? <Loader2 size={14} className="animate-spin" /> : <Wand2 size={14} />} {rendering ? "Rendering…" : `Render v${(renders.at(-1)?.version ?? 0) + 1} ($0)`}
        </button>
      </div>
      {error && <div className="rounded-lg border border-red-900 bg-red-950/50 px-3 py-2 text-sm text-red-300">{error}</div>}

      <div className="grid gap-3 xl:grid-cols-[230px_minmax(0,1fr)_300px]">
        <MediaBin bin={bin} music={doc.music.path} onAdd={addClip} onMusic={pickMusic} onUpload={upload} />
        <div className="flex min-w-0 flex-col gap-2">
          <Preview doc={doc} placed={lay.placed} totalSec={lay.totalSec} shotsSec={lay.shotsSec} t={t} setT={setT} playing={playing} setPlaying={setPlaying} />
          <Transport t={t} total={lay.totalSec} playing={playing} setPlaying={setPlaying} seek={seek} onSplit={splitHere} onText={addText} />
        </div>
        <Inspector
          sel={sel}
          doc={doc}
          clip={selClip}
          text={selText}
          bin={bin}
          t={t}
          lay={lay}
          setClip={setClip}
          setText={setText}
          update={update}
          onSplit={splitHere}
          onDelete={removeSel}
          onDuplicate={(c) => {
            const copy = { ...c, id: uid() };
            update((d) => {
              const i = d.clips.findIndex((x) => x.id === c.id);
              const clips = [...d.clips];
              clips.splice(i + 1, 0, copy);
              return { ...d, clips };
            });
            setSel({ kind: "clip", id: copy.id });
          }}
          onMusic={pickMusic}
          onUpload={upload}
        />
      </div>

      <Timeline doc={doc} lay={lay} t={t} seek={seek} sel={sel} setSel={setSel} live={live} update={update} checkpoint={checkpoint} />

      <Renders renders={renders} original={initial.run.finalPath} show={showRender} setShow={setShowRender} name={initial.run.name} />
    </div>
  );
}

// ------------------------------------------------------------------ preview (plays the document live in the browser)

interface AudioNodes {
  ac: AudioContext;
  nodes: Map<HTMLMediaElement, { gain: GainNode; filter: BiquadFilterNode }>;
}

function Preview(props: { doc: EditDoc; placed: Placed[]; totalSec: number; shotsSec: number; t: number; setT: (f: (t: number) => number) => void; playing: boolean; setPlaying: (p: boolean) => void }) {
  const { doc, placed, totalSec, shotsSec, t, setT, playing, setPlaying } = props;
  const vA = useRef<HTMLVideoElement>(null);
  const vB = useRef<HTMLVideoElement>(null);
  const au = useRef<HTMLAudioElement>(null);
  const audio = useRef<AudioNodes | null>(null);

  // the clock: the timeline time runs on its own; the media elements follow it
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let id = 0;
    const loop = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      setT((prev) => {
        const n = prev + dt;
        if (n >= totalSec) {
          setPlaying(false);
          return totalSec;
        }
        return n;
      });
      id = requestAnimationFrame(loop);
    };
    id = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(id);
  }, [playing, totalSec, setT, setPlaying]);

  // sound goes through Web Audio so the preview can duck and muffle it like the render (made on the first play: browsers need a click)
  useEffect(() => {
    if (!playing || audio.current) {
      audio.current?.ac.resume();
      return;
    }
    const ac = new AudioContext();
    const nodes = new Map<HTMLMediaElement, { gain: GainNode; filter: BiquadFilterNode }>();
    for (const el of [vA.current, vB.current, au.current]) {
      if (!el) continue;
      const src = ac.createMediaElementSource(el);
      const filter = ac.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = 20000;
      const gain = ac.createGain();
      src.connect(filter).connect(gain).connect(ac.destination);
      el.muted = false;
      nodes.set(el, { gain, filter });
    }
    audio.current = { ac, nodes };
  }, [playing]);

  // follow the clock
  useEffect(() => {
    const els = [vA.current!, vB.current!];
    if (!els[0] || !els[1]) return;
    const p = clipAt(placed, t);
    const prev = p && p.index > 0 ? placed[p.index - 1] : null;
    const inTrans = !!(p && prev && t < prev.end);
    const k = inTrans && p && prev ? clamp((t - p.start) / Math.max(0.01, prev.end - p.start), 0, 1) : 1;
    const want = new Map<HTMLVideoElement, { pl: Placed; weight: number; style: Partial<CSSStyleDeclaration>; top: boolean }>();
    if (p) {
      const kind = prev?.clip.transition ?? "cut";
      const incoming: Partial<CSSStyleDeclaration> = { opacity: "1", clipPath: "none", filter: "none" };
      const outgoing: Partial<CSSStyleDeclaration> = { opacity: "1", clipPath: "none", filter: "none" };
      if (inTrans) {
        if (kind === "fadeblack") {
          incoming.opacity = String(clamp(k * 2 - 1, 0, 1));
          outgoing.opacity = String(clamp(1 - k * 2, 0, 1));
        } else if (kind === "wipe") incoming.clipPath = `inset(0 0 0 ${(1 - k) * 100}%)`;
        else {
          incoming.opacity = String(k);
          if (kind === "whip") {
            incoming.filter = `blur(${(1 - k) * 12}px)`;
            outgoing.filter = `blur(${k * 12}px)`;
          }
        }
        want.set(els[(p.index - 1) % 2], { pl: prev!, weight: 1 - k, style: outgoing, top: false });
      }
      want.set(els[p.index % 2], { pl: p, weight: inTrans ? k : 1, style: incoming, top: true });
    }
    const ancAt = doc.anc.at;
    const muffleK = doc.anc.enabled && doc.anc.muffle ? clamp((t - ancAt) / Math.max(0.05, doc.anc.ramp), 0, 1) : 0;
    for (const el of els) {
      const w = want.get(el);
      const nodes = audio.current?.nodes.get(el);
      if (!w) {
        el.pause();
        el.style.opacity = "0";
        // preload the next clip in the idle element
        const cur = p ?? null;
        const next = cur ? placed[cur.index + 1] : null;
        if (next && el === els[next.index % 2] && el.dataset.src !== next.clip.src) {
          el.dataset.src = next.clip.src;
          el.src = media(next.clip.src);
          el.currentTime = next.clip.in;
        }
        continue;
      }
      const c = w.pl.clip;
      if (el.dataset.src !== c.src) {
        el.dataset.src = c.src;
        el.src = media(c.src);
      }
      const desired = sourceTime(w.pl, t);
      const drift = Math.abs(el.currentTime - desired);
      if (drift > (playing ? 0.3 : 0.02)) el.currentTime = desired;
      el.playbackRate = c.speed;
      Object.assign(el.style, w.style);
      el.style.zIndex = w.top ? "2" : "1";
      if (playing && el.paused) el.play().catch(() => undefined);
      if (!playing && !el.paused) el.pause();
      if (nodes) {
        nodes.gain.gain.value = c.volume * ambientGain(doc, t) * w.weight;
        nodes.filter.frequency.value = 20000 * Math.pow(420 / 20000, muffleK);
      }
    }
    // music
    const m = au.current;
    if (m) {
      const mus = doc.music;
      const on = !!mus.path && t >= mus.at && t < totalSec;
      if (mus.path && m.dataset.src !== mus.path) {
        m.dataset.src = mus.path;
        m.src = media(mus.path);
      }
      const nodes = audio.current?.nodes.get(m);
      if (on) {
        const desired = mus.offset + (t - mus.at);
        if (Math.abs(m.currentTime - desired) > (playing ? 0.3 : 0.05)) m.currentTime = desired;
        if (playing && m.paused) m.play().catch(() => undefined);
        if (!playing && !m.paused) m.pause();
        if (nodes) nodes.gain.gain.value = musicGain(doc, t) * musicFade(doc, t, totalSec);
      } else if (!m.paused) m.pause();
    }
  }, [t, playing, doc, placed, totalSec]);

  const onCard = doc.endCard.enabled && t >= shotsSec - 0.001;
  const cardK = onCard ? clamp((t - shotsSec) / 0.4, 0, 1) : 0;
  const ratio = doc.aspect === "9:16" ? "9 / 16" : doc.aspect === "1:1" ? "1 / 1" : "16 / 9";

  return (
    <div className="relative mx-auto w-full overflow-hidden rounded-xl border border-line bg-black" style={{ aspectRatio: ratio, maxHeight: "52vh", containerType: "size" }} data-testid="editor-preview">
      {[vA, vB].map((r, i) => (
        <video key={i} ref={r} muted playsInline preload="auto" className="absolute inset-0 h-full w-full object-cover" style={{ opacity: 0 }} />
      ))}
      <audio ref={au} preload="auto" muted={false} />
      {doc.texts
        .filter((x) => t >= x.start && t <= x.end)
        .map((x) => {
          const fade = Math.min(0.3, (x.end - x.start) / 3);
          const a = clamp(Math.min((t - x.start) / fade, (x.end - t) / fade), 0, 1);
          const top = x.position === "top" ? "8%" : x.position === "center" ? "50%" : x.position === "lower-third" ? "70%" : "90%";
          const shift = x.position === "center" ? "-50%" : x.position === "bottom" ? "-100%" : "0";
          return (
            <div key={x.id} className="pointer-events-none absolute left-0 right-0 z-10 text-center font-bold" style={{ top, transform: `translateY(${shift})`, opacity: a, color: x.color, fontSize: `${x.size * 100}cqh`, textShadow: "2px 2px 2px rgba(0,0,0,.55)", whiteSpace: "pre-wrap" }}>
              {x.text}
            </div>
          );
        })}
      {onCard && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-[4cqh] bg-[#0a0b10]" style={{ opacity: cardK }}>
          {doc.endCard.logoPath && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={media(doc.endCard.logoPath)} alt="End card logo" className="max-h-[60%] max-w-[70%] object-contain" />
          )}
          {doc.endCard.text && <div className="font-bold text-slate-100" style={{ fontSize: "6.6cqh" }}>{doc.endCard.text}</div>}
        </div>
      )}
      {!placed.length && <div className="absolute inset-0 flex items-center justify-center text-sm text-muted">Add a clip from the media bin</div>}
    </div>
  );
}

function Transport({ t, total, playing, setPlaying, seek, onSplit, onText }: { t: number; total: number; playing: boolean; setPlaying: (p: boolean) => void; seek: (t: number) => void; onSplit: () => void; onText: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button className="btn btn-sm" onClick={() => seek(0)} title="To the start">
        <SkipBack size={14} />
      </button>
      <button className="btn btn-primary btn-sm w-20" onClick={() => setPlaying(!playing)} title="Play / pause (Space)" data-testid="play">
        {playing ? <Pause size={14} /> : <Play size={14} />} {playing ? "Pause" : "Play"}
      </button>
      <span className="w-28 font-mono text-sm tabular-nums text-slate-200">
        {fmt(t)} / {fmt(total)}
      </span>
      <input type="range" min={0} max={total || 1} step={1 / FPS} value={t} onChange={(e) => seek(Number(e.target.value))} className="min-w-[120px] flex-1 accent-amber-500" aria-label="Playhead" />
      <button className="btn btn-sm" onClick={onSplit} title="Split the clip under the playhead (S)">
        <Scissors size={14} /> Split
      </button>
      <button className="btn btn-sm" onClick={onText} title="Add a text overlay at the playhead">
        <Type size={14} /> Text
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ media bin

function MediaBin({ bin, music, onAdd, onMusic, onUpload }: { bin: BinItem[]; music: string | null; onAdd: (b: BinItem) => void; onMusic: (b: BinItem) => void; onUpload: (f: File) => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const videos = bin.filter((b) => b.kind === "video");
  const audios = bin.filter((b) => b.kind === "audio");
  return (
    <div className="card flex max-h-[60vh] flex-col gap-2 overflow-y-auto p-3" data-testid="media-bin">
      <div className="flex items-center justify-between">
        <span className="label mb-0">Media</span>
        <button className="btn btn-sm" onClick={() => fileRef.current?.click()} title="Upload a music track or your own clip">
          <Upload size={13} /> Upload
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="audio/*,video/mp4,video/webm,video/quicktime"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onUpload(f);
            e.target.value = "";
          }}
        />
      </div>
      <p className="text-[11px] leading-snug text-muted">Every take of this run, including the ones the checks rejected. + puts one after the selected clip.</p>
      {videos.map((b) => (
        <div key={b.path} className="group rounded-lg border border-line bg-bg/60 p-1.5">
          <div className="h-10 rounded bg-cover bg-center" style={{ backgroundImage: `url(${strip(b.path)})`, backgroundSize: "auto 100%", backgroundRepeat: "repeat-x" }} />
          <div className="mt-1 flex items-center gap-1">
            <Film size={12} className="shrink-0 text-muted" />
            <span className="min-w-0 flex-1 truncate text-xs text-slate-200" title={b.name}>
              {b.name}
            </span>
            <span className="text-[11px] text-muted">{(b.seconds ?? 0).toFixed(1)}s</span>
            <button className="btn btn-sm px-1.5 py-0.5" onClick={() => onAdd(b)} title="Add to the timeline" aria-label={`Add ${b.name}`}>
              <Plus size={12} />
            </button>
          </div>
        </div>
      ))}
      <span className="label mb-0 mt-2">Music</span>
      {!audios.length && <p className="text-[11px] text-muted">Upload a track you are licensed to use (MP3, WAV, M4A…).</p>}
      {audios.map((b) => (
        <div key={b.path} className={`flex items-center gap-1 rounded-lg border p-1.5 ${music === b.path ? "border-accent/60 bg-accent/10" : "border-line bg-bg/60"}`}>
          <Music size={12} className="shrink-0 text-muted" />
          <span className="min-w-0 flex-1 truncate text-xs text-slate-200" title={b.name}>
            {b.name}
          </span>
          <span className="text-[11px] text-muted">{(b.seconds ?? 0).toFixed(0)}s</span>
          <button className="btn btn-sm px-1.5 py-0.5" onClick={() => onMusic(b)} disabled={music === b.path}>
            {music === b.path ? "In use" : "Use"}
          </button>
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ inspector

function Num({ label, value, onChange, step = 0.1, min, max, suffix }: { label: string; value: number; onChange: (v: number) => void; step?: number; min?: number; max?: number; suffix?: string }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      <div className="flex items-center gap-1">
        <input type="number" className="field py-1" step={step} min={min} max={max} value={Number.isFinite(value) ? r2(value) : 0} onChange={(e) => onChange(Number(e.target.value))} />
        {suffix && <span className="text-xs text-muted">{suffix}</span>}
      </div>
    </label>
  );
}

function Slider({ label, value, onChange, min, max, step, show }: { label: string; value: number; onChange: (v: number) => void; min: number; max: number; step: number; show: string }) {
  return (
    <label className="block">
      <span className="label flex justify-between">
        {label} <span className="normal-case text-slate-300">{show}</span>
      </span>
      <input type="range" className="w-full accent-amber-500" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

function Inspector(props: {
  sel: Sel;
  doc: EditDoc;
  clip: EditClip | null;
  text: EditText | null;
  bin: BinItem[];
  t: number;
  lay: ReturnType<typeof layout>;
  setClip: (id: string, p: Partial<EditClip>, record?: boolean) => void;
  setText: (id: string, p: Partial<EditText>, record?: boolean) => void;
  update: (fn: (d: EditDoc) => EditDoc) => void;
  onSplit: () => void;
  onDelete: () => void;
  onDuplicate: (c: EditClip) => void;
  onMusic: (b: BinItem) => void;
  onUpload: (f: File) => void;
}) {
  const { sel, doc, clip, text, bin, t, lay, setClip, setText, update } = props;
  const placed = clip ? lay.placed.find((p) => p.clip.id === clip.id) : null;
  const srcAtPlayhead = placed && t >= placed.start && t <= placed.end ? sourceTime(placed, t) : null;
  let body: React.ReactNode;

  if (clip) {
    const takes = bin.filter((b) => b.kind === "video");
    body = (
      <>
        <h3 className="text-sm font-semibold text-white">Clip · {clip.label}</h3>
        <p className="text-xs text-muted">
          On screen {placed?.start.toFixed(2)}–{placed?.end.toFixed(2)} s · {clipLen(clip).toFixed(2)} s · source {clip.srcSec.toFixed(1)} s
        </p>
        <label className="block">
          <span className="label">Take</span>
          <select
            className="field py-1"
            value={clip.src}
            onChange={(e) => {
              const b = takes.find((x) => x.path === e.target.value);
              if (!b) return;
              const srcSec = b.seconds || clip.srcSec;
              const inn = Math.min(clip.in, Math.max(0, srcSec - 0.5));
              setClip(clip.id, { src: b.path, label: b.name.replace(/ \(in the ad\)$/, ""), srcSec, in: inn, out: Math.min(srcSec, Math.max(inn + 0.5, clip.out)) });
            }}
          >
            {takes.map((b) => (
              <option key={b.path} value={b.path}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-2">
          <Num label="In (s of take)" value={clip.in} min={0} max={clip.out - 0.1} onChange={(v) => setClip(clip.id, { in: clamp(v, 0, clip.out - 0.1) })} />
          <Num label="Out (s of take)" value={clip.out} min={clip.in + 0.1} max={clip.srcSec} onChange={(v) => setClip(clip.id, { out: clamp(v, clip.in + 0.1, clip.srcSec) })} />
        </div>
        <div className="flex gap-2">
          <button className="btn btn-sm flex-1" disabled={srcAtPlayhead == null} onClick={() => srcAtPlayhead != null && setClip(clip.id, { in: r2(Math.min(srcAtPlayhead, clip.out - 0.1)) })} title="Start this clip at the playhead">
            [ In here
          </button>
          <button className="btn btn-sm flex-1" disabled={srcAtPlayhead == null} onClick={() => srcAtPlayhead != null && setClip(clip.id, { out: r2(Math.max(srcAtPlayhead, clip.in + 0.1)) })} title="End this clip at the playhead">
            Out here ]
          </button>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className="label">Speed</span>
            <select className="field py-1" value={clip.speed} onChange={(e) => setClip(clip.id, { speed: Number(e.target.value) })}>
              {[0.5, 0.75, 1, 1.25, 1.5, 2].map((s) => (
                <option key={s} value={s}>
                  {s === 1 ? "1× (normal)" : `${s}×${s < 1 ? " slow-mo" : ""}`}
                </option>
              ))}
            </select>
          </label>
          <Slider label="Clip sound" value={clip.volume} min={0} max={2} step={0.05} show={`${Math.round(clip.volume * 100)}%`} onChange={(v) => setClip(clip.id, { volume: v }, false)} />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className="label">Into next clip</span>
            <select className="field py-1" value={clip.transition} onChange={(e) => setClip(clip.id, { transition: e.target.value as EditClip["transition"] })}>
              {TRANSITIONS.map((x) => (
                <option key={x} value={x}>
                  {TRANSITION_LABEL[x]}
                </option>
              ))}
            </select>
          </label>
          {clip.transition !== "cut" && <Num label="Length" value={clip.transitionSec} step={0.05} min={0.1} max={2} suffix="s" onChange={(v) => setClip(clip.id, { transitionSec: clamp(v, 0.1, 2) })} />}
        </div>
        <div className="flex flex-wrap gap-2 pt-1">
          <button className="btn btn-sm" onClick={props.onSplit} title="Split at the playhead (S)">
            <Scissors size={13} /> Split
          </button>
          <button className="btn btn-sm" onClick={() => props.onDuplicate(clip)}>
            <Copy size={13} /> Duplicate
          </button>
          <button className="btn btn-danger btn-sm" onClick={props.onDelete} title="Delete (Del)">
            <Trash2 size={13} /> Delete
          </button>
        </div>
      </>
    );
  } else if (text) {
    body = (
      <>
        <h3 className="text-sm font-semibold text-white">Text overlay</h3>
        <textarea className="field" rows={2} value={text.text} onChange={(e) => setText(text.id, { text: e.target.value }, false)} />
        <div className="grid grid-cols-2 gap-2">
          <Num label="Start" value={text.start} suffix="s" onChange={(v) => setText(text.id, { start: clamp(v, 0, text.end - 0.2) })} />
          <Num label="End" value={text.end} suffix="s" onChange={(v) => setText(text.id, { end: clamp(v, text.start + 0.2, lay.totalSec) })} />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className="label">Position</span>
            <select className="field py-1" value={text.position} onChange={(e) => setText(text.id, { position: e.target.value as EditText["position"] })}>
              {TEXT_POSITIONS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="label">Colour</span>
            <input type="color" className="h-[34px] w-full cursor-pointer rounded-lg border border-line bg-bg" value={text.color} onChange={(e) => setText(text.id, { color: e.target.value }, false)} />
          </label>
        </div>
        <Slider label="Size" value={text.size} min={0.03} max={0.15} step={0.005} show={`${Math.round(text.size * 100)}% of height`} onChange={(v) => setText(text.id, { size: v }, false)} />
        <button className="btn btn-danger btn-sm self-start" onClick={props.onDelete}>
          <Trash2 size={13} /> Delete
        </button>
      </>
    );
  } else if (sel.kind === "sound") {
    const a = doc.anc;
    const setAnc = (p: Partial<EditDoc["anc"]>) => update((d) => ({ ...d, anc: { ...d.anc, ...p } }));
    body = (
      <>
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-white">
          <Headphones size={15} /> Noise-cancelling moment
        </h3>
        <p className="text-xs leading-snug text-muted">At this moment the clips&apos; own sound (the train) drops and gets muffled, the way it sounds inside closed headphones, and the music comes up. Drag the orange marker on the Sound track, or set it here.</p>
        <label className="flex items-center gap-2 text-sm text-slate-200">
          <input type="checkbox" checked={a.enabled} onChange={(e) => setAnc({ enabled: e.target.checked })} /> On
        </label>
        <div className="grid grid-cols-[1fr_auto] items-end gap-2">
          <Num label="At (s in the ad)" value={a.at} onChange={(v) => setAnc({ at: clamp(v, 0, lay.totalSec) })} />
          <button className="btn btn-sm mb-[2px]" onClick={() => setAnc({ at: r2(t), enabled: true })}>
            At playhead
          </button>
        </div>
        <Slider label="Ambience drop" value={a.duckDb} min={0} max={40} step={1} show={`−${a.duckDb} dB`} onChange={(v) => setAnc({ duckDb: v })} />
        <Slider label="Change takes" value={a.ramp} min={0.05} max={2} step={0.05} show={`${a.ramp.toFixed(2)} s`} onChange={(v) => setAnc({ ramp: v })} />
        <Slider label="Music before the moment" value={a.musicBefore} min={0} max={1} step={0.05} show={`${Math.round(a.musicBefore * 100)}%`} onChange={(v) => setAnc({ musicBefore: v })} />
        <label className="flex items-center gap-2 text-sm text-slate-200">
          <input type="checkbox" checked={a.muffle} onChange={(e) => setAnc({ muffle: e.target.checked })} /> Muffle the ambience (low-pass)
        </label>
        <Slider label="Clips' sound overall" value={doc.ambient.volume} min={0} max={2} step={0.05} show={`${Math.round(doc.ambient.volume * 100)}%`} onChange={(v) => update((d) => ({ ...d, ambient: { volume: v } }))} />
      </>
    );
  } else if (sel.kind === "music") {
    const m = doc.music;
    const setM = (p: Partial<EditDoc["music"]>) => update((d) => ({ ...d, music: { ...d.music, ...p } }));
    const tracks = bin.filter((b) => b.kind === "audio");
    body = (
      <>
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-white">
          <Music size={15} /> Music
        </h3>
        {tracks.length ? (
          <select className="field py-1" value={m.path ?? ""} onChange={(e) => (e.target.value ? props.onMusic(tracks.find((x) => x.path === e.target.value)!) : setM({ path: null, name: "" }))}>
            <option value="">No music</option>
            {tracks.map((b) => (
              <option key={b.path} value={b.path}>
                {b.name}
              </option>
            ))}
          </select>
        ) : (
          <p className="text-xs text-muted">No track yet: upload one in the media bin.</p>
        )}
        <div className="grid grid-cols-2 gap-2">
          <Num label="Starts at (ad)" value={m.at} suffix="s" onChange={(v) => setM({ at: clamp(v, 0, lay.totalSec) })} />
          <Num label="From (track)" value={m.offset} suffix="s" min={0} onChange={(v) => setM({ offset: Math.max(0, v) })} />
          <Num label="Fade in" value={m.fadeIn} suffix="s" min={0} onChange={(v) => setM({ fadeIn: clamp(v, 0, 10) })} />
          <Num label="Fade out" value={m.fadeOut} suffix="s" min={0} onChange={(v) => setM({ fadeOut: clamp(v, 0, 10) })} />
        </div>
        <Slider label="Volume" value={m.volume} min={0} max={2} step={0.05} show={`${Math.round(m.volume * 100)}%`} onChange={(v) => setM({ volume: v })} />
        <p className="text-[11px] text-muted">With the noise-cancelling moment on, the music plays at its &quot;before&quot; level until that moment.</p>
      </>
    );
  } else if (sel.kind === "endcard") {
    const e = doc.endCard;
    const setE = (p: Partial<EditDoc["endCard"]>) => update((d) => ({ ...d, endCard: { ...d.endCard, ...p } }));
    body = (
      <>
        <h3 className="text-sm font-semibold text-white">End card</h3>
        <label className="flex items-center gap-2 text-sm text-slate-200">
          <input type="checkbox" checked={e.enabled} onChange={(x) => setE({ enabled: x.target.checked })} /> On
        </label>
        <Num label="Length" value={e.seconds} suffix="s" step={0.5} min={0.5} max={10} onChange={(v) => setE({ seconds: clamp(v, 0.5, 10) })} />
        <label className="block">
          <span className="label">End line</span>
          <input className="field py-1" value={e.text} onChange={(x) => setE({ text: x.target.value })} />
        </label>
        <p className="text-[11px] text-muted">A logo that fills the whole card already carries its line, so no line is drawn over it in the render.</p>
      </>
    );
  } else {
    body = (
      <>
        <h3 className="text-sm font-semibold text-white">Project</h3>
        <label className="block">
          <span className="label">Colour grade (all clips)</span>
          <select className="field py-1" value={doc.grade} onChange={(e) => update((d) => ({ ...d, grade: e.target.value as EditDoc["grade"] }))}>
            {EDIT_GRADES.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        </label>
        <p className="text-xs leading-relaxed text-muted">
          {doc.aspect} · 1280 px · 24 fps
          <br />
          Click a clip, a text, the Sound or Music track, or the end card to edit it.
          <br />
          Keys: Space play · S split · Del delete · ←/→ frame (Shift: 1 s) · Ctrl+Z undo.
          <br />
          The preview shows cuts, transitions, texts and the sound mix live; the grade and exact transitions show in the render.
        </p>
      </>
    );
  }
  return (
    <div className="card flex max-h-[60vh] flex-col gap-2.5 overflow-y-auto p-3" data-testid="inspector">
      {body}
    </div>
  );
}

// ------------------------------------------------------------------ timeline

function Timeline(props: { doc: EditDoc; lay: ReturnType<typeof layout>; t: number; seek: (t: number) => void; sel: Sel; setSel: (s: Sel) => void; live: (fn: (d: EditDoc) => EditDoc) => void; update: (fn: (d: EditDoc) => EditDoc) => void; checkpoint: () => void }) {
  const { doc, lay, t, seek, sel, setSel, live, checkpoint } = props;
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(900);
  const [zoom, setZoom] = useState(1);
  const [drag, setDrag] = useState<{ id: string; x: number; to: number } | null>(null);
  useEffect(() => {
    if (!box.current) return;
    // only real size changes (rounded): a re-render must never feed back into the measured width
    const ro = new ResizeObserver(([e]) => setWidth((w) => (Math.abs(Math.round(e.contentRect.width) - w) > 1 ? Math.round(e.contentRect.width) : w)));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);
  const LABEL = 76;
  const pps = Math.max(10, ((width - LABEL - 16) / Math.max(1, lay.totalSec)) * zoom);
  const inner = LABEL + lay.totalSec * pps + 40;
  const xOf = (sec: number) => LABEL + sec * pps;
  /** timeline seconds under a pointer */
  const secAt = (clientX: number) => {
    const el = box.current!;
    return (clientX - el.getBoundingClientRect().left + el.scrollLeft - LABEL) / pps;
  };
  const scrub = (e: React.PointerEvent) => {
    seek(secAt(e.clientX));
    startDrag(e, (_dx, ev) => seek(secAt(ev.clientX)));
  };
  /** where a dragged clip would land: before the first clip whose middle is right of the pointer */
  const dropIndex = (sec: number, id: string) => {
    const others = lay.placed.filter((p) => p.clip.id !== id);
    const i = others.findIndex((p) => (p.start + p.end) / 2 > sec);
    return i < 0 ? others.length : i;
  };

  const ticks = [];
  const step = pps > 60 ? 0.5 : pps > 25 ? 1 : 2;
  for (let s = 0; s <= lay.totalSec + 0.001; s += step) ticks.push(s);
  const isSel = (kind: string, id?: string) => sel.kind === kind && (!id || ("id" in sel && sel.id === id));
  const anc = doc.anc;
  const mus = doc.music;

  return (
    <div className="card min-w-0 p-2" data-testid="timeline">
      <div className="mb-1 flex items-center gap-2 px-1">
        <span className="label mb-0">Timeline</span>
        <span className="text-[11px] text-muted">drag a clip to move it · drag its edges to trim · click the ruler to seek</span>
        <div className="ml-auto flex items-center gap-1">
          <button className="btn btn-sm px-1.5" onClick={() => setZoom((z) => Math.max(1, z / 1.5))} aria-label="Zoom out">
            <Minus size={12} />
          </button>
          <span className="w-10 text-center text-[11px] text-muted">{Math.round(zoom * 100)}%</span>
          <button className="btn btn-sm px-1.5" onClick={() => setZoom((z) => Math.min(8, z * 1.5))} aria-label="Zoom in">
            <Plus size={12} />
          </button>
        </div>
      </div>
      <div ref={box} className="relative w-full min-w-0 max-w-full select-none overflow-x-auto overflow-y-hidden rounded-lg bg-bg/70">
        <div className="relative" style={{ width: inner, height: 214 }}>
          {/* ruler */}
          <div className="absolute left-0 right-0 top-0 h-6 cursor-pointer border-b border-line" style={{ paddingLeft: LABEL }} onPointerDown={scrub} data-testid="ruler">
            {ticks.map((s) => (
              <div key={s} className="absolute top-0 h-full border-l border-line/70 pl-1 text-[10px] text-muted" style={{ left: xOf(s) }}>
                {Number.isInteger(s) ? `${s}s` : ""}
              </div>
            ))}
          </div>
          {/* track labels */}
          {[
            ["Video", 30, 64],
            ["Text", 100, 30],
            ["Sound", 136, 34],
            ["Music", 176, 30],
          ].map(([name, top, h]) => (
            <div key={name as string} className="sticky left-0 z-30 flex items-center border-r border-line bg-panel px-2 text-[11px] font-medium uppercase tracking-wide text-muted" style={{ position: "absolute", top: top as number, height: h as number, width: LABEL - 6 }}>
              {name}
            </div>
          ))}

          {/* video track */}
          {lay.placed.map((p) => {
            const c = p.clip;
            const w = (p.end - p.start) * pps;
            // the strip covers the whole take: scale it so the kept part fills the block
            const bgW = (w * c.srcSec) / Math.max(0.01, c.out - c.in);
            const left = drag?.id === c.id ? xOf(p.start) + drag.x : xOf(p.start);
            const trim = (edge: "in" | "out") => (e: React.PointerEvent) => {
              checkpoint();
              const c0 = c;
              startDrag(e, (dx) => {
                const dSrc = (dx / pps) * c0.speed;
                live((d) => ({
                  ...d,
                  clips: d.clips.map((x) => (x.id !== c0.id ? x : edge === "in" ? { ...x, in: r2(clamp(c0.in + dSrc, 0, c0.out - 0.2)) } : { ...x, out: r2(clamp(c0.out + dSrc, c0.in + 0.2, c0.srcSec)) })),
                }));
              });
            };
            const move = (e: React.PointerEvent) => {
              setSel({ kind: "clip", id: c.id });
              const startSec = secAt(e.clientX);
              startDrag(
                e,
                (dx, ev) => setDrag({ id: c.id, x: dx, to: dropIndex(secAt(ev.clientX), c.id) }),
                (moved, ev) => {
                  setDrag(null);
                  if (!moved) return seek(startSec);
                  const to = dropIndex(secAt(ev.clientX), c.id);
                  props.update((d) => {
                    const rest = d.clips.filter((x) => x.id !== c.id);
                    rest.splice(to, 0, c);
                    return { ...d, clips: rest };
                  });
                },
              );
            };
            const tr = c.transition !== "cut" && p.index < lay.placed.length - 1 ? lay.placed[p.index + 1].start : null;
            return (
              <div
                key={c.id}
                className={`absolute overflow-hidden rounded-md border-2 ${isSel("clip", c.id) ? "z-20 border-accent" : "z-10 border-slate-600 hover:border-slate-400"} ${drag?.id === c.id ? "opacity-70 shadow-xl" : ""}`}
                style={{ left, width: Math.max(6, w), top: 30, height: 64, cursor: "grab", backgroundImage: `url(${strip(c.src)})`, backgroundSize: `${bgW}px 100%`, backgroundPositionX: `${-(c.in / Math.max(0.01, c.srcSec)) * bgW}px`, backgroundColor: "#1a1d26" }}
                onPointerDown={move}
                data-testid={`clip-${c.label}`}
              >
                <div className="pointer-events-none absolute inset-x-0 top-0 truncate bg-black/60 px-1.5 text-[11px] font-medium text-white">
                  {c.label} · {(p.end - p.start).toFixed(1)}s{c.speed !== 1 ? ` · ${c.speed}×` : ""}
                </div>
                {tr != null && <div className="pointer-events-none absolute bottom-0 right-0 top-0 bg-gradient-to-r from-transparent to-amber-400/50" style={{ width: (p.end - tr) * pps }} title={TRANSITION_LABEL[c.transition]} />}
                <div className="absolute bottom-0 left-0 top-0 w-2 cursor-ew-resize bg-white/0 hover:bg-white/40" onPointerDown={trim("in")} title="Trim the start" />
                <div className="absolute bottom-0 right-0 top-0 w-2 cursor-ew-resize bg-white/0 hover:bg-white/40" onPointerDown={trim("out")} title="Trim the end" />
              </div>
            );
          })}
          {drag && (
            <div
              className="absolute z-30 w-0.5 bg-accent"
              style={{
                top: 26,
                height: 72,
                left: xOf((() => {
                  const others = lay.placed.filter((p) => p.clip.id !== drag.id);
                  return drag.to >= others.length ? lay.shotsSec : others[drag.to].start;
                })()),
              }}
            />
          )}
          {doc.endCard.enabled && (
            <div
              className={`absolute flex cursor-pointer items-center justify-center rounded-md border-2 bg-[#0a0b10] text-[11px] text-slate-300 ${isSel("endcard") ? "border-accent" : "border-slate-700 hover:border-slate-500"}`}
              style={{ left: xOf(lay.shotsSec), width: doc.endCard.seconds * pps, top: 30, height: 64 }}
              onPointerDown={(e) => {
                e.stopPropagation();
                setSel({ kind: "endcard" });
              }}
            >
              End card · {doc.endCard.seconds}s
            </div>
          )}

          {/* text track */}
          {doc.texts.map((x) => {
            const moveText = (mode: "move" | "start" | "end") => (e: React.PointerEvent) => {
              setSel({ kind: "text", id: x.id });
              checkpoint();
              const x0 = x;
              startDrag(e, (dx) => {
                const d = dx / pps;
                live((doc2) => ({
                  ...doc2,
                  texts: doc2.texts.map((y) => {
                    if (y.id !== x0.id) return y;
                    if (mode === "start") return { ...y, start: r2(clamp(x0.start + d, 0, x0.end - 0.2)) };
                    if (mode === "end") return { ...y, end: r2(clamp(x0.end + d, x0.start + 0.2, lay.totalSec)) };
                    const len = x0.end - x0.start;
                    const s = r2(clamp(x0.start + d, 0, lay.totalSec - len));
                    return { ...y, start: s, end: r2(s + len) };
                  }),
                }));
              });
            };
            return (
              <div
                key={x.id}
                className={`absolute truncate rounded border-2 bg-sky-900/70 px-1.5 text-[11px] leading-[26px] text-sky-100 ${isSel("text", x.id) ? "z-20 border-accent" : "border-sky-700"}`}
                style={{ left: xOf(x.start), width: Math.max(8, (x.end - x.start) * pps), top: 100, height: 30, cursor: "grab" }}
                onPointerDown={moveText("move")}
              >
                {x.text}
                <div className="absolute bottom-0 left-0 top-0 w-1.5 cursor-ew-resize" onPointerDown={moveText("start")} />
                <div className="absolute bottom-0 right-0 top-0 w-1.5 cursor-ew-resize" onPointerDown={moveText("end")} />
              </div>
            );
          })}

          {/* sound track: the clips' ambience level and the noise-cancelling marker */}
          <div className={`absolute cursor-pointer rounded border ${isSel("sound") ? "border-accent" : "border-line"} bg-emerald-950/40`} style={{ left: LABEL, width: lay.shotsSec * pps, top: 136, height: 34 }} onPointerDown={() => setSel({ kind: "sound" })} data-testid="sound-track">
            <svg className="absolute inset-0 h-full w-full" preserveAspectRatio="none" viewBox={`0 0 ${Math.max(1, lay.shotsSec * pps)} 34`}>
              <polyline
                fill="none"
                stroke="#34d399"
                strokeWidth="2"
                points={Array.from({ length: 80 }, (_, i) => {
                  const s = (i / 79) * lay.shotsSec;
                  return `${s * pps},${32 - clamp(ambientGain(doc, s) / 2, 0, 1) * 28}`;
                }).join(" ")}
              />
            </svg>
            <span className="pointer-events-none absolute left-1.5 top-0.5 text-[10px] text-emerald-300">clips&apos; sound</span>
          </div>
          {anc.enabled && (
            <div
              className="absolute z-30 flex cursor-ew-resize flex-col items-center"
              style={{ left: xOf(anc.at) - 7, top: 132, height: 42, width: 14 }}
              onPointerDown={(e) => {
                setSel({ kind: "sound" });
                checkpoint();
                const a0 = anc.at;
                startDrag(e, (dx) => live((d) => ({ ...d, anc: { ...d.anc, at: r2(clamp(a0 + dx / pps, 0, lay.totalSec)) } })));
              }}
              title={`Noise cancelling switches on at ${anc.at.toFixed(2)} s`}
              data-testid="anc-marker"
            >
              <Headphones size={13} className="text-amber-400" />
              <div className="w-0.5 flex-1 bg-amber-400" />
            </div>
          )}

          {/* music track */}
          <div className={`absolute cursor-pointer rounded border ${isSel("music") ? "border-accent" : "border-line"} ${mus.path ? "bg-violet-950/60" : "bg-transparent"}`} style={{ left: mus.path ? xOf(mus.at) : LABEL, width: mus.path ? Math.max(8, (lay.totalSec - mus.at) * pps) : lay.totalSec * pps, top: 176, height: 30 }} onPointerDown={(e) => {
              setSel({ kind: "music" });
              if (!mus.path) return;
              checkpoint();
              const at0 = mus.at;
              startDrag(e, (dx) => live((d) => ({ ...d, music: { ...d.music, at: r2(clamp(at0 + dx / pps, 0, lay.totalSec - 0.5)) } })));
            }}>
            {mus.path ? (
              <svg className="absolute inset-0 h-full w-full" preserveAspectRatio="none" viewBox={`0 0 ${Math.max(1, (lay.totalSec - mus.at) * pps)} 30`}>
                <polyline
                  fill="none"
                  stroke="#a78bfa"
                  strokeWidth="2"
                  points={Array.from({ length: 80 }, (_, i) => {
                    const s = mus.at + (i / 79) * (lay.totalSec - mus.at);
                    return `${(s - mus.at) * pps},${28 - clamp((musicGain(doc, s) * musicFade(doc, s, lay.totalSec)) / 2, 0, 1) * 26}`;
                  }).join(" ")}
                />
              </svg>
            ) : null}
            <span className="pointer-events-none absolute left-1.5 top-0.5 truncate text-[10px] text-violet-300">{mus.path ? mus.name : "no music: upload a track in the media bin"}</span>
          </div>

          {/* playhead */}
          <div className="pointer-events-none absolute z-40 w-0.5 bg-red-500" style={{ left: xOf(t), top: 0, height: 214 }}>
            <div className="absolute -left-[5px] top-0 h-3 w-3 rotate-45 bg-red-500" />
          </div>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ renders

function Renders({ renders, original, show, setShow, name }: { renders: RenderItem[]; original: string | null; show: RenderItem | null; setShow: (r: RenderItem | null) => void; name: string }) {
  const list = [...renders].reverse();
  return (
    <div className="card grid gap-3 p-3 lg:grid-cols-[minmax(0,1fr)_280px]" data-testid="renders">
      <div>
        <span className="label">{show ? `Render v${show.version} · ${show.seconds.toFixed(1)} s` : original ? "The run's ad (before editing)" : "Renders"}</span>
        {show || original ? <video key={show?.path ?? original!} src={media(show?.path ?? original!)} controls className="max-h-[48vh] w-full rounded-lg bg-black" /> : <p className="text-sm text-muted">No render yet.</p>}
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="label">Versions</span>
        {list.map((r) => (
          <div key={r.version} className={`flex items-center gap-2 rounded-lg border px-2 py-1.5 text-sm ${show?.version === r.version ? "border-accent/60 bg-accent/10" : "border-line"}`}>
            <button className="min-w-0 flex-1 text-left text-slate-200" onClick={() => setShow(r)}>
              v{r.version} · {r.seconds.toFixed(1)} s<span className="ml-1 text-[11px] text-muted">{new Date(r.createdAt).toLocaleTimeString()}</span>
            </button>
            <a className="btn btn-sm px-1.5 py-0.5" href={`${media(r.path)}?download=${encodeURIComponent(`${name} v${r.version}`)}`} title="Download">
              <Download size={12} />
            </a>
          </div>
        ))}
        {original && (
          <button className={`rounded-lg border px-2 py-1.5 text-left text-sm ${!show ? "border-accent/60 bg-accent/10" : "border-line"} text-slate-300`} onClick={() => setShow(null)}>
            The run&apos;s ad (before editing)
          </button>
        )}
      </div>
    </div>
  );
}
