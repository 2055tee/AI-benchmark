"use client";
import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Plus, RefreshCw, RotateCcw, Save, Sparkles, Trash2 } from "lucide-react";
import { api } from "@/lib/client";
import { SceneFixProposal, useRunJob, type SceneFixView } from "./scene-fix";

type Step = { sec: number; what: string };
type Draft = Record<string, { actionSteps: Step[]; characterIds: string[] }>;
type Edit = { by?: "reviewer" | "director"; summary?: string; notesUsed?: string[] };
const usd = (n: number) => `${n.toFixed(2)}`;

/** the director's rule: the action fills at most ~80% of the shot (script.ts ACTION_MARGIN) */
const ACTION_MARGIN = 1.2;

/**
 * Step 9, the scene's script: what happens in it, step by step, and who is in it. For a clip that did what the
 * script said but the script itself was wrong (a hard action, the wrong person). A note fights the script; this
 * changes it. "Fix scene" (one short Claude call) finds the steps that clash with the notes or that the video model
 * cannot do, and lets the reviewer choose (SceneFixProposal); the steps can also be changed by hand. Timing stays as
 * the director set it, so the scene keeps its place in the ad.
 */
export function SceneScript({
  runId,
  unit,
  script,
  edits,
  original,
  sceneNotes,
  fix,
  active,
  onSaved,
  onReroll,
  setError,
}: {
  runId: string;
  /** the scene as the snapshot gives it ({ shot, scene }) */
  unit: any;
  /** the run's script with the edits applied */
  script: any;
  /** DirectorConfig.scriptEdits */
  edits: Record<string, Edit>;
  /** the director's own version of the rewritten shots */
  original: Record<string, { action: string; actionSteps: Step[]; characterIds: string[] }>;
  /** every note of this scene, oldest first */
  sceneNotes: any[];
  /** the scene's "Fix scene" proposal waiting for choices (DirectorConfig.sceneFixes) */
  fix?: SceneFixView;
  active: boolean;
  onSaved: () => void;
  onReroll: (unitId: string, mode: string) => void;
  setError: (e: string | null) => void;
}) {
  const sceneId: string = unit?.shot?.id ?? "";
  const shotIds: string[] = unit?.scene?.shotIds ?? (unit?.shot ? [unit.shot.id] : []);
  const shots = useMemo(() => shotIds.map((id) => script?.shots?.find((x: any) => x.id === id)).filter(Boolean), [script, shotIds.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  const source: Draft = useMemo(
    () => Object.fromEntries(shots.map((x: any) => [x.id, { actionSteps: (x.actionSteps ?? []).map((st: Step) => ({ sec: st.sec, what: st.what })), characterIds: [...(x.characterIds ?? [])] }])),
    [shots],
  );
  const [draft, setDraft] = useState<Draft>(source);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState("keyframe");
  const [open, setOpen] = useState(false);
  const [ask, setAsk] = useState("");
  const job = useRunJob(active, JSON.stringify(fix ?? null));
  const rewriting = job.waiting;
  const sourceKey = JSON.stringify(source);
  useEffect(() => setDraft(JSON.parse(sourceKey)), [sourceKey]);
  // another scene: start closed, with no request typed
  useEffect(() => {
    setOpen(false);
    setAsk("");
  }, [sceneId]);
  // the proposal came back: the request box empties
  useEffect(() => {
    if (fix) setAsk("");
  }, [fix?.createdAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = JSON.stringify(draft) !== sourceKey;
  const mine = shotIds.map((id) => edits?.[id]).filter(Boolean) as Edit[];
  const edited = mine.length > 0;
  const byDirector = mine.find((e) => e.by === "director");
  const openNotes = sceneNotes.filter((n) => n.status === "open" || n.status === "failed");
  const usedNumbers = (byDirector?.notesUsed ?? []).map((id) => sceneNotes.findIndex((n) => n.id === id) + 1).filter((k) => k > 0);
  const valid = Object.values(draft).every((d) => d.actionSteps.some((s) => s.what.trim()));

  const setShot = (id: string, f: (d: Draft[string]) => Draft[string]) => setDraft((all) => ({ ...all, [id]: f(all[id]) }));
  const call = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    call(() =>
      api(`/api/director/runs/${runId}/script`, {
        method: "PATCH",
        json: { unitId: sceneId, shots: Object.entries(draft).map(([id, d]) => ({ id, actionSteps: d.actionSteps.filter((s) => s.what.trim()), characterIds: d.characterIds })) },
      }),
    );
  const revert = () => call(() => api(`/api/director/runs/${runId}/script?unit=${encodeURIComponent(sceneId)}`, { method: "DELETE" }));
  const review = () =>
    call(async () => {
      job.start();
      try {
        await api(`/api/director/runs/${runId}/script/fix`, { method: "POST", json: { unitId: sceneId, ask } });
      } catch (e) {
        job.stop();
        throw e;
      }
    });
  const est = unit?.rerollEstimate as { video: number; panel: number } | undefined;

  if (!shots.length) return null;
  return (
    <div className="rounded-lg border border-line p-2 text-xs" data-testid="scene-script">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-slate-200">Scene script · {sceneId}</span>
        {edited && <span className="chip border-amber-600 text-amber-300">{byDirector ? "rewritten by the director" : "rewritten by you"}</span>}
        <button className="btn btn-sm ml-auto" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />} {open ? "Hide steps" : "Show steps"}
        </button>
      </div>

      {byDirector?.summary && !rewriting && (
        <div className="mt-1.5 rounded border border-sky-800 bg-sky-950/40 p-1.5 text-sky-100" data-testid="director-summary">
          <span className="font-medium">What the director changed: </span>
          {byDirector.summary}
          {usedNumbers.length > 0 && (
            <span className="text-muted">
              {" "}
              Note{usedNumbers.length > 1 ? "s" : ""} {usedNumbers.join(", ")} {usedNumbers.length > 1 ? "are" : "is"} now in the script, so {usedNumbers.length > 1 ? "they no longer go" : "it no longer goes"} into the take.
            </span>
          )}
        </div>
      )}

      {/* Fix scene: the notes and the failed checks against the script, with choices (nothing is saved until the reviewer picks) */}
      {fix ? (
        <SceneFixProposal key={fix.createdAt} runId={runId} sceneId={sceneId} fix={fix} notes={sceneNotes} active={active} estimate={est} onSaved={onSaved} setError={setError} />
      ) : (
        <div className="mt-1.5 flex flex-wrap items-start gap-2">
          <textarea
            className="field min-h-[2.25rem] flex-1 !py-1 text-xs"
            placeholder={`Anything else to change? (optional${openNotes.length ? `: your ${openNotes.length} open note${openNotes.length > 1 ? "s" : ""} on ${sceneId} and the video check are used` : ""}) e.g. Krit opens the bottle, not Mai`}
            value={ask}
            maxLength={1000}
            disabled={rewriting}
            onChange={(e) => setAsk(e.target.value)}
            aria-label="What should change in the script"
          />
          <button
            className="btn btn-sm btn-primary"
            disabled={busy || active || rewriting || dirty}
            onClick={review}
            title="One short Claude call: it finds the steps that clash with your notes or that the video model cannot do, and gives you choices. Nothing changes until you pick."
          >
            <Sparkles size={12} /> Fix scene · ~$0.05
          </button>
        </div>
      )}
      {rewriting && !fix && <p className="mt-1 text-sky-300">The director is reading {sceneId}&apos;s script, notes and checks… (about 20–60 s)</p>}
      {dirty && !fix && <p className="mt-1 text-muted">Save or undo your own changes first to use Fix scene.</p>}

      {open && (
        <>
          <p className="mt-2 text-muted">Each step&apos;s seconds only set how long it takes compared with the others; the scene&apos;s timing stays as it is.</p>
          {shots.map((sh: any) => {
            const d = draft[sh.id];
            if (!d) return null;
            const total = d.actionSteps.reduce((a, s) => a + (Number(s.sec) || 0), 0);
            const tooLong = total * ACTION_MARGIN > sh.screenSec + 0.05;
            return (
              <div key={sh.id} className="mt-2 rounded border border-line/70 p-2">
                <div className="mb-1 flex flex-wrap items-center gap-2">
                  <span className="font-medium text-white">{sh.id}</span>
                  <span className="text-muted">
                    {sh.screenSec}s on screen · {sh.camera?.framing}
                  </span>
                </div>
                <div className="mb-1.5 flex flex-wrap items-center gap-2">
                  <span className="text-muted">People:</span>
                  {script.characters.map((c: any) => (
                    <label key={c.id} className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={d.characterIds.includes(c.id)}
                        onChange={(e) => setShot(sh.id, (x) => ({ ...x, characterIds: e.target.checked ? [...x.characterIds, c.id] : x.characterIds.filter((k) => k !== c.id) }))}
                      />
                      {c.name}
                    </label>
                  ))}
                </div>
                <ol className="flex flex-col gap-1">
                  {d.actionSteps.map((st, k) => (
                    <li key={k} className="flex items-start gap-1.5">
                      <span className="mt-1.5 w-4 text-right text-muted">{k + 1}.</span>
                      <input
                        type="number"
                        min={0.5}
                        max={10}
                        step={0.5}
                        className="field !w-16 !py-1 text-xs"
                        value={st.sec}
                        aria-label={`seconds of step ${k + 1}`}
                        onChange={(e) => setShot(sh.id, (x) => ({ ...x, actionSteps: x.actionSteps.map((s, j) => (j === k ? { ...s, sec: Number(e.target.value) } : s)) }))}
                      />
                      <textarea
                        className="field min-h-[2.5rem] flex-1 !py-1 text-xs"
                        value={st.what}
                        maxLength={400}
                        aria-label={`step ${k + 1}`}
                        onChange={(e) => setShot(sh.id, (x) => ({ ...x, actionSteps: x.actionSteps.map((s, j) => (j === k ? { ...s, what: e.target.value } : s)) }))}
                      />
                      <button
                        className="btn btn-sm"
                        disabled={d.actionSteps.length < 2}
                        onClick={() => setShot(sh.id, (x) => ({ ...x, actionSteps: x.actionSteps.filter((_, j) => j !== k) }))}
                        aria-label={`Remove step ${k + 1}`}
                      >
                        <Trash2 size={12} />
                      </button>
                    </li>
                  ))}
                </ol>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <button className="btn btn-sm" disabled={d.actionSteps.length >= 10} onClick={() => setShot(sh.id, (x) => ({ ...x, actionSteps: [...x.actionSteps, { sec: 1.5, what: "" }] }))}>
                    <Plus size={12} /> Add step
                  </button>
                  <span className={tooLong ? "text-amber-300" : "text-muted"}>
                    {total.toFixed(1)}s of action{tooLong ? ` is more than this shot holds (about ${(sh.screenSec / ACTION_MARGIN).toFixed(1)}s): the steps will be rushed. Cut a step or merge two.` : ""}
                  </span>
                </div>
                {original?.[sh.id] && (
                  <details className="mt-1">
                    <summary className="cursor-pointer text-muted">The original script</summary>
                    <ol className="mt-1 list-decimal pl-5 text-slate-400">
                      {original[sh.id].actionSteps.map((s, j) => (
                        <li key={j}>
                          {s.sec}s · {s.what}
                        </li>
                      ))}
                    </ol>
                  </details>
                )}
              </div>
            );
          })}
        </>
      )}

      {(edited || dirty) && (
        <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
          {edited && !dirty && (
            <button className="btn btn-sm" disabled={busy || active} onClick={revert} title="Put this scene back as the original script had it">
              <RotateCcw size={12} /> Back to the original
            </button>
          )}
          {dirty && (
            <>
              <button className="btn btn-sm" disabled={busy} onClick={() => setDraft(JSON.parse(sourceKey))}>
                Undo changes
              </button>
              <button className="btn btn-sm btn-primary" disabled={busy || active || !valid} onClick={save}>
                <Save size={12} /> Save script
              </button>
            </>
          )}
        </div>
      )}
      {!dirty && edited && !rewriting && !fix && (
        <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-line pt-2">
          <select className="field !w-auto !py-1 text-xs" value={mode} onChange={(e) => setMode(e.target.value)} aria-label="What to re-make">
            <option value="keyframe">new storyboard panel + new clip (the old panel shows the old script)</option>
            <option value="video">new clip from the same storyboard panel</option>
            <option value="video-no-keyframe">new clip without a panel</option>
          </select>
          <button className="btn btn-sm btn-primary" disabled={active} onClick={() => onReroll(sceneId, mode)}>
            <RefreshCw size={12} /> Re-roll {sceneId} with this script{openNotes.length ? ` + ${openNotes.length} note${openNotes.length > 1 ? "s" : ""}` : ""}
            {est ? ` · ~${usd(est.video + (mode === "keyframe" ? est.panel : 0))}` : ""}
          </button>
        </div>
      )}
    </div>
  );
}
