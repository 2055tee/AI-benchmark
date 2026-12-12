"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { ImagePlus, MessageSquarePlus, Pause, Play, Plus, Square, X } from "lucide-react";
import { api } from "@/lib/client";
import { media } from "@/components/director-parts";
import { ALLOWED_UPLOAD_MIME, MAX_UPLOAD_BYTES } from "@/lib/pipeline/assets";

/** A scene (or shot) as it sits in the stitched ad. */
export interface SceneBound {
  id: string;
  /** seconds in the ad */
  from: number;
  to: number;
  /** where the ad's part of this scene starts in the scene's own clip */
  editIn: number;
}

type Box = { x: number; y: number; w: number; h: number };

const clamp = (v: number) => Math.min(1, Math.max(0, v));

/**
 * The ad as a strip of scene blocks, each as wide as its time on screen. Click a block to edit that scene.
 * The playhead follows the ad.
 */
export function SceneTimeline({ bounds, units, now, selected, onSelect }: { bounds: SceneBound[]; units: any[]; now: number; selected: string; onSelect: (b: SceneBound) => void }) {
  const total = bounds.at(-1)?.to || 1;
  return (
    <div className="relative mt-2 flex h-14 w-full overflow-hidden rounded-lg border border-line" data-testid="scene-timeline">
      {bounds.map((b) => {
        const u = units.find((x) => x.shot.id === b.id);
        const thumb = u?.keyframe?.choice?.path;
        return (
          <button
            key={b.id}
            onClick={() => onSelect(b)}
            title={`${b.id}: ${b.from}–${b.to}s`}
            className={`relative h-full border-r border-black/60 bg-bg bg-cover bg-center text-left ${selected === b.id ? "ring-2 ring-inset ring-sky-400" : "opacity-80 hover:opacity-100"}`}
            style={{ width: `${((b.to - b.from) / total) * 100}%`, backgroundImage: thumb ? `url(${media(thumb)})` : undefined }}
          >
            <span className="absolute left-1 top-1 rounded bg-black/70 px-1 text-[10px] text-white">{b.id}</span>
            {u?.currentClip?.flagged && <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-amber-400" title="flagged by the video check" />}
          </button>
        );
      })}
      <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-red-500" style={{ left: `${Math.min(100, (now / total) * 100)}%` }} />
    </div>
  );
}

/** The exact prompt sent for a clip, split into its titled blocks (SCENE CONTEXT, BEATS, ...). */
function PromptBlocks({ prompt }: { prompt: string }) {
  const blocks = useMemo(
    () =>
      prompt.split(/\n\n+/).reduce<{ title: string; body: string }[]>((out, part) => {
        const [first, ...rest] = part.split("\n");
        if (/^[A-Z][A-Z0-9 &'()/-]{2,}$/.test(first.trim())) out.push({ title: first.trim(), body: rest.join("\n") });
        else if (out.length) out[out.length - 1].body += `\n\n${part}`;
        else out.push({ title: "PROMPT", body: part });
        return out;
      }, []),
    [prompt],
  );
  return (
    <div className="flex flex-col gap-1">
      {blocks.map((b, i) => (
        <details key={i} open={/BEATS|OPENING FRAME|HUMAN REVIEWER/.test(b.title)} className="rounded border border-line px-2 py-1">
          <summary className="cursor-pointer text-[11px] font-medium text-slate-300">{b.title}</summary>
          <pre className="mt-1 whitespace-pre-wrap break-words text-[11px] text-slate-400">{b.body.trim()}</pre>
        </details>
      ))}
    </div>
  );
}

/**
 * One scene: scrub its clip to the bad moment, draw a box around what is wrong, say what to fix, optionally
 * attach a reference image (this scene, or every scene). The note is then re-rolled from the notes list.
 */
export function SceneEditor({
  runId,
  unit,
  bound,
  aspect,
  seek,
  onAdded,
  setError,
  note,
  onNoteDone,
  sceneNotes = [],
  onOpenNote,
  focus,
}: {
  runId: string;
  unit: any;
  bound?: SceneBound;
  aspect: string;
  seek: { t: number; n: number } | null;
  onAdded: () => void;
  setError: (e: string | null) => void;
  /** a saved note opened with "Go to": its text and box are loaded here to view or change */
  note?: any | null;
  onNoteDone?: () => void;
  /** every note of this scene, oldest first: they are shown together here until another scene is picked */
  sceneNotes?: any[];
  /** open one of this scene's notes (load it and jump to its moment) */
  onOpenNote?: (id: string) => void;
  /** changes when "Go to" is pressed: scroll the editor into view and put the cursor in the note box */
  focus?: number;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  const [t, setT] = useState(0);
  const [dur, setDur] = useState(unit?.currentClip?.seconds ?? 0);
  const [playing, setPlaying] = useState(false);
  const [boxMode, setBoxMode] = useState(false);
  const [box, setBox] = useState<Box | null>(null);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const [text, setText] = useState("");
  const [ref, setRef] = useState<{ path: string; mime: string } | null>(null);
  const [refLabel, setRefLabel] = useState("the product");
  const [refAll, setRefAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const clip = unit?.currentClip?.path as string | undefined;

  // a new scene: start clean
  useEffect(() => {
    setBox(null);
    setBoxMode(false);
    setText("");
    setRef(null);
    setT(0);
  }, [unit?.shot?.id, clip]);

  // a saved note opened with "Go to" (runs after the clean start above): its text and box come back
  const loaded = note && note.shotId === unit?.shot?.id ? note : null;
  const canSave = !!loaded && (loaded.status === "open" || loaded.status === "failed");
  useEffect(() => {
    if (!loaded) return;
    setText(canSave ? loaded.text : "");
    setBox(loaded.detail?.box ?? null);
    setBoxMode(false);
    setRef(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded?.id, unit?.shot?.id]);

  // "Go to": bring the editor to the top of the screen, ready to type
  useEffect(() => {
    if (!focus) return;
    rootRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    textRef.current?.focus({ preventScroll: true });
  }, [focus]);

  // the ad was paused inside this scene: jump to the same moment in the scene's clip
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !seek) return;
    v.pause();
    v.currentTime = seek.t;
    setT(seek.t);
  }, [seek]);

  if (!unit) return <p className="text-xs text-muted">Pick a scene on the timeline.</p>;
  const prompt = (unit.videos ?? []).filter((v: any) => v.prompt && v.output?.path === clip).at(-1)?.prompt ?? (unit.videos ?? []).filter((v: any) => v.prompt).at(-1)?.prompt ?? "";

  const toggle = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      setBoxMode(false);
      v.play();
    } else v.pause();
  };
  const seekTo = (s: number) => {
    const v = videoRef.current;
    if (v) v.currentTime = s;
    setT(s);
  };
  const point = (e: React.PointerEvent) => {
    const r = areaRef.current!.getBoundingClientRect();
    return { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height) };
  };

  const uploadRef = async (files: FileList | null) => {
    const f = files?.[0];
    if (!f) return;
    if (!ALLOWED_UPLOAD_MIME.includes(f.type)) return setError("Use a PNG, JPG or WebP image");
    if (f.size > MAX_UPLOAD_BYTES) return setError("Image is larger than 10 MB");
    setBusy(true);
    try {
      const body = new FormData();
      body.append("file", f);
      setRef(await api<{ path: string; mime: string }>("/api/uploads", { method: "POST", body }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const closeNote = () => {
    setText("");
    setBox(null);
    setBoxMode(false);
    onNoteDone?.();
  };
  // saves the loaded note: the text, and the moment and box when the note is pinned to this clip
  const saveNote = async () => {
    if (!loaded) return;
    setBusy(true);
    try {
      const clipT = Math.round(t * 10) / 10;
      const adT = bound ? Math.round((bound.from + Math.max(0, clipT - bound.editIn)) * 10) / 10 : null;
      const pinned = !!loaded.detail?.clipPath;
      await api(`/api/director/runs/${runId}/notes/${loaded.id}`, {
        method: "PATCH",
        json: { text, ...(pinned ? { clipTimeSec: clipT, timeSec: adT, box: box && box.w > 0 ? box : null } : {}) },
      });
      closeNote();
      onAdded();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    setBusy(true);
    try {
      const clipT = Math.round(t * 10) / 10;
      const adT = bound ? Math.round((bound.from + Math.max(0, clipT - bound.editIn)) * 10) / 10 : null;
      await api(`/api/director/runs/${runId}/notes`, {
        method: "POST",
        json: {
          shotId: unit.shot.id,
          timeSec: adT,
          text,
          ...(clip ? { clipPath: clip, clipTimeSec: clipT } : {}),
          ...(box ? { box } : {}),
          ...(ref ? { ref: { ...ref, label: refLabel, scope: refAll ? "all" : "scene" } } : {}),
        },
      });
      setText("");
      setBox(null);
      setBoxMode(false);
      setRef(null);
      setRefAll(false);
      onAdded();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const shown = box;
  return (
    <div ref={rootRef} className="flex scroll-mt-4 flex-col gap-2" data-testid="scene-editor">
      <div className="text-sm font-medium text-white">
        {unit.scene ? `Scene ${unit.shot.id} (shots ${unit.scene.shotIds.join(", ")})` : `Shot ${unit.shot.id}`}
        {bound && <span className="font-normal text-muted"> · {bound.from}–{bound.to}s in the ad · clip {Number(dur || 0).toFixed(1)}s</span>}
      </div>
      <div ref={areaRef} className={`relative ${aspect} select-none overflow-hidden rounded bg-black`}>
        {clip ? (
          <video
            ref={videoRef}
            key={clip}
            src={media(clip)}
            className="h-full w-full object-contain"
            onTimeUpdate={(e) => setT(e.currentTarget.currentTime)}
            onLoadedMetadata={(e) => setDur(e.currentTarget.duration)}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
          />
        ) : (
          <div className="flex h-full items-center justify-center text-xs text-muted">No clip yet</div>
        )}
        <div
          className={`absolute inset-0 ${boxMode ? "cursor-crosshair" : "pointer-events-none"}`}
          onPointerDown={(e) => {
            if (!boxMode) return;
            (e.target as HTMLElement).setPointerCapture(e.pointerId);
            const p = point(e);
            setDrag(p);
            setBox({ x: p.x, y: p.y, w: 0, h: 0 });
          }}
          onPointerMove={(e) => {
            if (!drag) return;
            const p = point(e);
            setBox({ x: Math.min(drag.x, p.x), y: Math.min(drag.y, p.y), w: Math.abs(p.x - drag.x), h: Math.abs(p.y - drag.y) });
          }}
          onPointerUp={() => setDrag(null)}
        >
          {sceneNotes.map((n, i) =>
            n.id !== loaded?.id && n.detail?.box && n.detail?.clipTimeSec != null && Math.abs(n.detail.clipTimeSec - t) < 0.35 ? (
              <div key={n.id} className="absolute border-2 border-dashed border-sky-400 bg-sky-400/10" style={{ left: `${n.detail.box.x * 100}%`, top: `${n.detail.box.y * 100}%`, width: `${n.detail.box.w * 100}%`, height: `${n.detail.box.h * 100}%` }}>
                <span className="absolute -top-0.5 left-0 rounded-br bg-sky-500 px-1 text-[10px] font-semibold text-black">{i + 1}</span>
              </div>
            ) : null,
          )}
          {shown && shown.w > 0 && (
            <div className="absolute border-[3px] border-red-500 bg-red-500/10" style={{ left: `${shown.x * 100}%`, top: `${shown.y * 100}%`, width: `${shown.w * 100}%`, height: `${shown.h * 100}%` }} />
          )}
        </div>
      </div>
      <div className="flex items-center gap-2">
        <button className="btn btn-sm" onClick={toggle} disabled={!clip} aria-label={playing ? "Pause" : "Play"}>
          {playing ? <Pause size={13} /> : <Play size={13} />}
        </button>
        <input type="range" min={0} max={dur || 0} step={0.05} value={t} onChange={(e) => seekTo(Number(e.target.value))} className="flex-1" aria-label="Scrub the scene" disabled={!clip} />
        <span className="w-12 text-right text-xs tabular-nums text-muted">{t.toFixed(1)}s</span>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <button
          className={`btn btn-sm ${boxMode ? "btn-primary" : ""}`}
          disabled={!clip}
          onClick={() => {
            videoRef.current?.pause();
            setBoxMode(!boxMode);
          }}
        >
          <Square size={12} /> {boxMode ? "Drawing: drag over the wrong spot" : "Mark the wrong spot"}
        </button>
        {box && box.w > 0 && (
          <button className="btn btn-sm" onClick={() => setBox(null)}>
            <X size={12} /> Clear box
          </button>
        )}
        <span className="text-muted">The note is pinned to {t.toFixed(1)}s of this scene&apos;s clip.</span>
      </div>
      {sceneNotes.length > 0 && (
        <div className="rounded-lg border border-line p-2 text-xs" data-testid="scene-notes">
          <div className="mb-1 flex items-center justify-between">
            <span className="font-medium text-slate-200">
              Notes on {unit.shot.id} ({sceneNotes.length}){sceneNotes.filter((n) => n.status === "open" || n.status === "failed").length > 1 && <span className="font-normal text-muted"> · one re-roll fixes them all together</span>}
            </span>
            {loaded && (
              <button className="btn btn-sm" onClick={closeNote}>
                <Plus size={12} /> New note
              </button>
            )}
          </div>
          <ol className="flex flex-col gap-1">
            {sceneNotes.map((n, i) => (
              <li key={n.id}>
                <button
                  onClick={() => onOpenNote?.(n.id)}
                  className={`flex w-full items-start gap-2 rounded px-1.5 py-1 text-left ${n.id === loaded?.id ? "bg-sky-950/60 ring-1 ring-sky-500" : "hover:bg-white/5"}`}
                  title="Open this note: jump to its moment and edit it"
                >
                  <span className="mt-0.5 rounded bg-sky-500 px-1 text-[10px] font-semibold text-black">{i + 1}</span>
                  <span className="flex-1">
                    <span className="text-muted">{n.detail?.clipTimeSec != null ? `@ ${n.detail.clipTimeSec}s` : "no moment"}{n.status !== "open" ? ` · ${n.status === "rerolled" ? "made a take" : n.status === "scripted" ? "in the script" : n.status}` : ""} </span>
                    <span className="whitespace-pre-wrap text-slate-200">{n.text}</span>
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </div>
      )}
      {loaded && (
        <div className="text-xs text-sky-200" data-testid="loaded-note">
          {canSave
            ? `Editing note ${sceneNotes.findIndex((n) => n.id === loaded.id) + 1}: change the text, scrub to a new moment or redraw the box, then save.${loaded.detail?.ref ? " Its reference image stays." : ""}`
            : `Note ${sceneNotes.findIndex((n) => n.id === loaded.id) + 1} already made a take, so it can't change. Write a new note below.`}
        </div>
      )}
      <textarea ref={textRef} className="field h-20 text-sm" placeholder="What is wrong here and how it should be, e.g. The label on the cup is wrong; it must be the red Bow label" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="rounded-lg border border-line p-2 text-xs">
        {ref ? (
          <div className="flex flex-wrap items-center gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={media(ref.path)} alt="reference" className="h-12 w-12 rounded object-cover" />
            <input className="field !w-48 !py-1 text-xs" value={refLabel} onChange={(e) => setRefLabel(e.target.value)} aria-label="What the image shows" placeholder="what it shows, e.g. the product" />
            <label className="flex items-center gap-1 text-slate-300">
              <input type="checkbox" checked={refAll} onChange={(e) => setRefAll(e.target.checked)} /> use for every scene
            </label>
            <button className="btn btn-sm" onClick={() => setRef(null)} aria-label="Remove the reference image">
              <X size={12} />
            </button>
          </div>
        ) : (
          <label className="flex cursor-pointer items-center gap-1.5 text-muted hover:text-white">
            <ImagePlus size={13} /> Add a reference image (e.g. the correct product photo)
            <input type="file" accept={ALLOWED_UPLOAD_MIME.join(",")} className="hidden" onChange={(e) => uploadRef(e.target.files)} />
          </label>
        )}
      </div>
      <div className="flex justify-end gap-2">
        {canSave ? (
          <>
            <button className="btn btn-sm" onClick={closeNote}>
              Cancel
            </button>
            <button className="btn btn-sm btn-primary" disabled={!text.trim() || busy} onClick={saveNote}>
              <MessageSquarePlus size={14} /> Save changes
            </button>
          </>
        ) : (
          <button className="btn btn-sm btn-primary" disabled={!text.trim() || busy} onClick={add}>
            <MessageSquarePlus size={14} /> Add note
          </button>
        )}
      </div>
      {prompt && (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted">Video prompt of this clip</summary>
          <div className="mt-1">
            <PromptBlocks prompt={prompt} />
          </div>
        </details>
      )}
    </div>
  );
}
