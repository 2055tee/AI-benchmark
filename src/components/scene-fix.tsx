"use client";
import { useEffect, useRef, useState } from "react";
import { Check, RefreshCw, Shuffle, Sparkles, X } from "lucide-react";
import { api } from "@/lib/client";

type Step = { sec: number; what: string };
type Issue = {
  id: string;
  shotId: string;
  step: number;
  beat: string;
  kind: "contradiction" | "hard";
  noteId?: string;
  why: string;
  options: Step[][];
  rounds: number;
  mine?: { text: string; hard: boolean; why: string; steps: Step[] };
};
export type SceneFixView = { createdAt: number; summary: string; issues: Issue[]; lookNoteIds: string[]; pending?: string };
type Pick = number | "mine" | "keep";

const LETTERS = "abcdef";
const usd = (n: number) => `$${n.toFixed(2)}`;
const stepsText = (o: Step[]) => o.map((s) => `${s.sec}s · ${s.what}`).join("  →  ");

/**
 * Waits for a job of the run (a short Claude call started by a POST) to finish: the run turns busy, then idle again,
 * or the data the job writes changes. `watch` is that data, as a string.
 */
export function useRunJob(active: boolean, watch: string) {
  const [waiting, setWaiting] = useState(false);
  const saw = useRef(false);
  const at = useRef(watch);
  useEffect(() => {
    if (!waiting) return;
    if (active) saw.current = true;
    else if (saw.current || watch !== at.current) setWaiting(false);
  }, [active, waiting, watch]);
  const start = () => {
    saw.current = false;
    at.current = watch;
    setWaiting(true);
  };
  return { waiting, start, stop: () => setWaiting(false) };
}

/**
 * Step 9, "Fix scene": the director's proposal for one scene. Each issue is a step of the script: a note that
 * clashes with it (one option: the step as the note wants it) or a step too hard for the video model (a, b, c).
 * The reviewer picks, writes their own (the director judges it: doable, or three simpler versions of it), asks for
 * more options, or keeps the step. Nothing changes until "Save" or "Save and re-roll".
 */
export function SceneFixProposal({
  runId,
  sceneId,
  fix,
  notes,
  active,
  estimate,
  onSaved,
  setError,
}: {
  runId: string;
  sceneId: string;
  fix: SceneFixView;
  /** every note of the scene, oldest first (for their numbers) */
  notes: any[];
  active: boolean;
  /** what a re-roll of this scene costs: the take, and a new storyboard panel */
  estimate?: { video: number; panel: number };
  onSaved: () => void;
  setError: (e: string | null) => void;
}) {
  // a note against the script starts on "change it"; a step too hard waits for the reviewer's pick
  const [picks, setPicks] = useState<Record<string, Pick>>(() => Object.fromEntries(fix.issues.filter((i) => i.kind === "contradiction").map((i) => [i.id, 0 as Pick])));
  const [own, setOwn] = useState<Record<string, string>>({});
  const [mode, setMode] = useState("keyframe");
  const [busy, setBusy] = useState(false);
  const job = useRunJob(active, JSON.stringify(fix));
  const noteNo = (id?: string) => (id ? notes.findIndex((n) => n.id === id) + 1 : 0);

  // a verdict came back: "doable" picks the reviewer's own version; new options clear a pick that no longer exists
  const mineKey = JSON.stringify(fix.issues.map((i) => [i.id, i.rounds, i.mine?.text, i.mine?.hard]));
  const rounds = useRef<Record<string, number>>(Object.fromEntries(fix.issues.map((i) => [i.id, i.rounds])));
  useEffect(() => {
    const judged = fix.issues.filter((i) => i.mine && i.mine.text === (own[i.id] ?? "").trim());
    const renewed = fix.issues.filter((i) => rounds.current[i.id] !== i.rounds).map((i) => i.id);
    rounds.current = Object.fromEntries(fix.issues.map((i) => [i.id, i.rounds]));
    setPicks((p) => {
      const next = { ...p };
      for (const i of fix.issues) {
        // a letter picked in the last round means another option now
        if (typeof next[i.id] === "number" && (renewed.includes(i.id) || !i.options[next[i.id] as number])) delete next[i.id];
        if (judged.includes(i)) {
          if (i.mine!.hard) delete next[i.id];
          else next[i.id] = "mine";
        }
      }
      return next;
    });
    // the text box empties once its version shows as a choice
    if (judged.length) setOwn((o) => Object.fromEntries(Object.entries(o).filter(([id]) => !judged.some((i) => i.id === id))));
  }, [mineKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const call = async (fn: () => Promise<unknown>, viaJob = false) => {
    setBusy(true);
    if (viaJob) job.start();
    try {
      await fn();
      if (!viaJob) onSaved();
    } catch (e) {
      job.stop();
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const options = (issueId: string, mine: string) => call(() => api(`/api/director/runs/${runId}/script/fix/options`, { method: "POST", json: { unitId: sceneId, issueId, mine } }), true);
  const apply = (reroll: string | null) =>
    call(() =>
      api(`/api/director/runs/${runId}/script/fix/apply`, {
        method: "POST",
        json: { unitId: sceneId, choices: fix.issues.map((i) => ({ issueId: i.id, pick: picks[i.id] ?? "keep" })), reroll },
      }),
    );
  const discard = () => call(() => api(`/api/director/runs/${runId}/script/fix?unit=${encodeURIComponent(sceneId)}`, { method: "DELETE" }));

  const working = active || busy || job.waiting || !!fix.pending;
  const allPicked = fix.issues.every((i) => picks[i.id] !== undefined);
  const changes = fix.issues.filter((i) => picks[i.id] !== undefined && picks[i.id] !== "keep").length;
  const price = estimate ? estimate.video + (mode === "keyframe" ? estimate.panel : 0) : 0;
  const looks = fix.lookNoteIds.map(noteNo).filter((k) => k > 0);

  return (
    <div className="mt-1.5 rounded border border-sky-800 bg-sky-950/30 p-2" data-testid="scene-fix">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-sky-100">Fix scene · {sceneId}</span>
        <span className="text-muted">{fix.summary}</span>
      </div>

      {fix.issues.length === 0 && <p className="mt-1.5 text-slate-300">Nothing in the script clashes with your notes, and no step looks too hard. Re-roll with the notes as they are.</p>}

      <ol className="mt-2 flex flex-col gap-2">
        {fix.issues.map((i) => {
          const pick = picks[i.id];
          const thinking = fix.pending === i.id;
          const setPick = (p: Pick) => setPicks((all) => ({ ...all, [i.id]: p }));
          const n = noteNo(i.noteId);
          return (
            <li key={i.id} className="rounded border border-line/70 p-2" data-testid="fix-issue">
              <div className="flex flex-wrap items-center gap-1.5">
                {i.kind === "contradiction" ? <span className="chip border-amber-600 text-amber-300">your note vs the script</span> : <span className="chip border-rose-600 text-rose-300">too hard for the video model</span>}
                <span className="text-muted">
                  {i.shotId} step {i.step}
                  {n ? ` · note ${n}` : i.kind === "hard" ? " · from the video check" : ""}
                  {i.rounds > 1 ? ` · round ${i.rounds}` : ""}
                </span>
              </div>
              <p className="mt-1 text-slate-200">{i.why}</p>
              <p className="mt-0.5 text-slate-500">
                Now: <span className="line-through">{i.beat}</span>
              </p>

              <div className="mt-1.5 flex flex-col gap-1" role="radiogroup" aria-label={`Choices for ${i.shotId} step ${i.step}`}>
                {i.options.map((o, k) => (
                  <label key={k} className={`flex cursor-pointer items-start gap-1.5 rounded p-1 ${pick === k ? "bg-sky-900/50" : ""}`}>
                    <input type="radio" name={`${sceneId}-${i.id}`} checked={pick === k} onChange={() => setPick(k)} disabled={thinking} className="mt-0.5" />
                    <span>
                      <span className="font-semibold text-white">{i.kind === "contradiction" ? "Change it:" : `${LETTERS[k]}.`}</span> {stepsText(o)}
                    </span>
                  </label>
                ))}
                {i.mine && (
                  <label className={`flex cursor-pointer items-start gap-1.5 rounded p-1 ${pick === "mine" ? "bg-sky-900/50" : ""}`}>
                    <input type="radio" name={`${sceneId}-${i.id}`} checked={pick === "mine"} onChange={() => setPick("mine")} disabled={thinking} className="mt-0.5" />
                    <span>
                      <span className="font-semibold text-white">{i.mine.hard ? "Yours anyway:" : "Yours:"}</span> {i.mine.hard ? i.mine.text : stepsText(i.mine.steps)}{" "}
                      {i.mine.hard ? <span className="text-rose-300">(likely too hard: {i.mine.why})</span> : <span className="text-emerald-300">(looks doable)</span>}
                    </span>
                  </label>
                )}
                <label className={`flex cursor-pointer items-start gap-1.5 rounded p-1 ${pick === "keep" ? "bg-sky-900/50" : ""}`}>
                  <input type="radio" name={`${sceneId}-${i.id}`} checked={pick === "keep"} onChange={() => setPick("keep")} disabled={thinking} className="mt-0.5" />
                  <span className="text-slate-300">Keep the script as it is{n ? " (the note stays a note for the take)" : ""}</span>
                </label>
              </div>

              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <input
                  className="field flex-1 !py-1 text-xs"
                  placeholder="Other: write your own version of this step"
                  value={own[i.id] ?? ""}
                  maxLength={400}
                  disabled={working}
                  onChange={(e) => setOwn((o) => ({ ...o, [i.id]: e.target.value }))}
                  aria-label={`Your own version of ${i.shotId} step ${i.step}`}
                />
                <button className="btn btn-sm" disabled={working || !(own[i.id] ?? "").trim()} onClick={() => options(i.id, own[i.id] ?? "")} title="The director judges it: doable, it becomes your choice; too hard, you get three simpler versions of it (one short Claude call)">
                  <Check size={12} /> Check mine · ~$0.02
                </button>
                <button className="btn btn-sm" disabled={working} onClick={() => options(i.id, "")} title="Three new, different options (one short Claude call)">
                  <Shuffle size={12} /> More options · ~$0.02
                </button>
              </div>
              {thinking && <p className="mt-1 text-sky-300">The director is working on this step… (about 10–40 s)</p>}
            </li>
          );
        })}
      </ol>

      {looks.length > 0 && (
        <p className="mt-2 text-muted">
          Note{looks.length > 1 ? "s" : ""} {looks.join(", ")} {looks.length > 1 ? "are" : "is"} about looks only: {looks.length > 1 ? "they stay notes" : "it stays a note"} for the take, with no script change.
        </p>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-line pt-2">
        <button className="btn btn-sm" disabled={working} onClick={discard} title="Drop these choices; the script stays as it is">
          <X size={12} /> Discard
        </button>
        {!allPicked && fix.issues.length > 0 && <span className="text-amber-300">Pick an answer for every step to go on.</span>}
        <span className="ml-auto flex flex-wrap items-center gap-2">
          {fix.issues.length > 0 && (
            <button className="btn btn-sm" disabled={working || !allPicked} onClick={() => apply(null)} title="Write your choices into the scene's script; no image or video is made">
              Save to script only
            </button>
          )}
          <select className="field !w-auto !py-1 text-xs" value={mode} onChange={(e) => setMode(e.target.value)} aria-label="What to re-make">
            <option value="keyframe">new storyboard panel + new clip</option>
            <option value="video">new clip from the same storyboard panel</option>
          </select>
          <button className="btn btn-sm btn-primary" disabled={working || !allPicked} onClick={() => apply(mode)} data-testid="fix-apply-reroll">
            {changes ? <Sparkles size={12} /> : <RefreshCw size={12} />} {changes ? "Save and re-roll" : "Re-roll"} {sceneId}
            {estimate ? ` · ~${usd(price)}` : ""}
          </button>
        </span>
      </div>
    </div>
  );
}
