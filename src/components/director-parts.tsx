"use client";
import { useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Download, Upload, XCircle } from "lucide-react";
import { usd } from "@/lib/client";

export const STEP_LABELS = [
  "1 Director's script",
  "2 References",
  "3 Check A",
  "4 Shot breakdown",
  "5 Keyframes",
  "6 Check B",
  "7 Video",
  "8 Edit + stitch",
  "9 Human review",
];

/** Which of the 9 steps a run phase covers. */
const PHASE_STEPS: Record<string, number[]> = { script: [0], references: [1, 2], breakdown: [3], keyframes: [4, 5], video: [6], stitch: [7], review: [8] };

export function StepRail({ phase, status }: { phase: string; status: string }) {
  const cur = PHASE_STEPS[phase] ?? [0];
  const done = (i: number) => (status === "completed" ? i < 8 : i < cur[0]);
  return (
    <ol className="flex flex-wrap gap-1.5" aria-label="Pipeline steps">
      {STEP_LABELS.map((s, i) => {
        const active = cur.includes(i) && status === "running";
        const bad = cur.includes(i) && ["failed", "aborted_budget", "cancelled"].includes(status);
        const cls = bad
          ? "border-red-800 text-red-300 bg-red-950/40"
          : active
            ? "border-sky-700 text-sky-300 bg-sky-950/50 animate-pulse"
            : done(i) || (status === "completed" && i === 8)
              ? "border-emerald-800 text-emerald-300 bg-emerald-950/30"
              : "border-line text-slate-500";
        return (
          <li key={s} className={`chip ${cls}`} aria-current={active ? "step" : undefined}>
            {s}
          </li>
        );
      })}
    </ol>
  );
}

export const media = (p: string) => `/api/media/${p}`;
export const downloadUrl = (p: string, name: string) => `/api/media/${p}?download=${encodeURIComponent(name)}`;

/** A small "save this file" link for a generated image or video. */
export function DownloadLink({ path, name, label = "Download" }: { path: string; name: string; label?: string }) {
  return (
    <a className="inline-flex items-center gap-1 text-xs text-muted hover:text-white" href={downloadUrl(path, name)} download>
      <Download size={13} /> {label}
    </a>
  );
}

export function CheckList({ check }: { check: { items: { item: string; ok: boolean; note: string }[]; fix: string; error?: string | null; status?: string } }) {
  if (check.error) return <p className="text-xs text-red-300">Check failed: {check.error}</p>;
  if (check.status === "running") return <p className="text-xs text-sky-300">Checking…</p>;
  return (
    <div className="text-xs">
      <ul className="flex flex-col gap-1">
        {check.items.map((x, i) => (
          <li key={i} className="flex gap-1.5">
            {x.ok ? <CheckCircle2 size={13} className="mt-0.5 shrink-0 text-emerald-400" /> : <XCircle size={13} className="mt-0.5 shrink-0 text-red-400" />}
            <span className={x.ok ? "text-slate-300" : "text-red-200"}>
              {x.item}
              {x.note && <span className="text-muted"> · {x.note}</span>}
            </span>
          </li>
        ))}
      </ul>
      {check.fix && <p className="mt-2 rounded border border-amber-900/60 bg-amber-950/30 p-2 text-amber-200">Fix asked for: {check.fix}</p>}
    </div>
  );
}

export function ChoiceBadge({ choice }: { choice: any }) {
  if (!choice) return null;
  if (choice.source === "upload")
    return (
      <span className="chip border-violet-800 text-violet-300">
        <Upload size={11} /> your photo
      </span>
    );
  if (choice.passed) return <span className="chip border-emerald-800 text-emerald-300"><CheckCircle2 size={11} /> passed{choice.attempt > 1 ? " on retry" : ""}</span>;
  return (
    <span className="chip border-amber-700 text-amber-300" title={choice.reason}>
      <AlertTriangle size={11} /> flagged
    </span>
  );
}

/** A reference or keyframe: the chosen image, and (expandable) every attempt with its check. */
export function CheckedImage({ title, subtitle, data, aspect = "aspect-video" }: { title: string; subtitle?: string; data: any; aspect?: string }) {
  const [open, setOpen] = useState(false);
  const choice = data?.choice;
  const attempts: any[] = data?.attempts ?? [];
  const latest = choice?.path ?? attempts.filter((a) => a.image?.path).at(-1)?.image?.path;
  const failed = attempts.find((a) => a.status === "failed" || a.status === "refused");
  return (
    <div className="card overflow-hidden">
      <div className={`relative ${aspect} bg-bg`}>
        {/* media served from data/media; next/image adds nothing here */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {latest ? <img src={media(latest)} alt={title} className="h-full w-full object-cover" /> : <div className="flex h-full items-center justify-center text-xs text-muted">{data?.running ? "generating…" : failed ? "failed" : "waiting"}</div>}
        {data?.running && <span className="absolute right-2 top-2 chip border-sky-700 bg-sky-950/80 text-sky-300 animate-pulse">working</span>}
      </div>
      <div className="p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="truncate text-sm font-medium text-white">{title}</div>
            {subtitle && <div className="line-clamp-2 text-xs text-muted">{subtitle}</div>}
            {latest && <div className="mt-1"><DownloadLink path={latest} name={title.replace(/\s*\(.*\)$/, "").toLowerCase()} /></div>}
          </div>
          <ChoiceBadge choice={choice} />
        </div>
        {choice && !choice.passed && choice.source !== "upload" && <p className="mt-1 text-xs text-amber-300/90">{choice.reason}</p>}
        {failed && !choice && <p className="mt-1 text-xs text-red-300">{failed.error}</p>}
        {attempts.length > 0 && (
          <button className="mt-2 flex items-center gap-1 text-xs text-muted hover:text-white" onClick={() => setOpen(!open)} aria-expanded={open}>
            {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />} {attempts.length} attempt{attempts.length > 1 ? "s" : ""} · {usd(attempts.reduce((s, a) => s + (a.costUsd ?? 0), 0))}
          </button>
        )}
        {open && (
          <div className="mt-2 flex flex-col gap-3">
            {attempts.map((a) => (
              <div key={a.attempt} className="rounded-lg border border-line p-2">
                <div className="mb-1.5 flex items-center justify-between text-xs">
                  <span className="font-medium text-white">Attempt {a.attempt}{choice?.attempt === a.attempt ? " · used" : ""}</span>
                  <span className="text-muted">{a.status}</span>
                </div>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {a.image?.path && <img src={media(a.image.path)} alt={`attempt ${a.attempt}`} className="mb-2 w-full rounded" />}
                {a.error && <p className="mb-1 text-xs text-red-300">{a.error}</p>}
                {a.check ? <CheckList check={a.check} /> : <p className="text-xs text-muted">not checked yet</p>}
                <details className="mt-2 text-xs text-muted">
                  <summary className="cursor-pointer">Prompt</summary>
                  <pre className="mt-1 whitespace-pre-wrap break-words text-[11px] text-slate-400">{a.prompt}</pre>
                </details>
              </div>
            ))}
            {data?.pick && <p className="text-xs text-muted">Pick: {data.pick.better} · {data.pick.reason}</p>}
          </div>
        )}
      </div>
    </div>
  );
}
