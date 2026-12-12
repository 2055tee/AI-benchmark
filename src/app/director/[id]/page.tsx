"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { Ban, Crosshair, Pencil, Play, RefreshCw, Scissors, Trash2 } from "lucide-react";
import { api, secs, usd, when } from "@/lib/client";
import { ErrorBox, LoadingBlock, Notice, PageHeader, StatusBadge, VendorChip } from "@/components/ui";
import { CheckedImage, DownloadLink, StepRail, media } from "@/components/director-parts";
import { SceneEditor, SceneTimeline, type SceneBound } from "@/components/scene-editor";
import { SceneScript } from "@/components/scene-script";

/** Live run snapshot over Server-Sent Events, with a plain fetch as the first load and fallback. */
function useDirectorRun(id: string) {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let es: EventSource | null = null;
    let alive = true;
    api(`/api/director/runs/${id}`)
      .then((d) => alive && setData(d))
      .catch((e) => alive && setError(e.message));
    es = new EventSource(`/api/director/runs/${id}/events`);
    es.addEventListener("snapshot", (ev) => {
      try {
        const d = JSON.parse((ev as MessageEvent).data);
        if (d && alive) setData(d);
      } catch {
        /* ignore */
      }
    });
    return () => {
      alive = false;
      es?.close();
    };
  }, [id]);
  const reload = () => api(`/api/director/runs/${id}`).then(setData).catch((e) => setError(e.message));
  return { data, error, reload };
}

const CUT_LABEL: Record<string, string> = { cut_on_action: "cut on action", match_cut: "match cut", insert: "insert", whip_pan: "whip pan", dissolve: "dissolve", hard_cut: "hard cut", none: "end" };

export default function DirectorRunPage() {
  const { id } = useParams<{ id: string }>();
  const { data, error, reload } = useDirectorRun(id);
  const [actionError, setActionError] = useState<string | null>(null);

  if (error) return <ErrorBox message={error} retry={reload} />;
  if (!data) return <LoadingBlock rows={4} />;
  const { run, script, references, storyboard, shots, stitches, notes, vendors, costByStep } = data;
  const active = run.active;
  const act = async (url: string, json?: unknown) => {
    setActionError(null);
    try {
      await api(url, { method: "POST", json: json ?? {} });
      reload();
    } catch (e) {
      setActionError((e as Error).message);
    }
  };
  const finalStitch = [...stitches].reverse().find((s: any) => s.status === "success");

  return (
    <>
      <PageHeader
        title={run.name}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge status={run.status} />
            <span>step: {run.phase}</span>
            <span>· spent {usd(run.spendUsd)} of ~{usd(run.estimate?.totalUsd ?? 0, 2)} est.</span>
            <span>· {run.config.style}</span>
            <span>· started {when(run.createdAt)}</span>
          </span>
        }
        actions={
          <>
            <Link className="btn btn-sm" href="/director">All runs</Link>
            {active && (
              <button className="btn btn-sm btn-danger" onClick={() => act(`/api/director/runs/${id}/cancel`)}>
                <Ban size={14} /> Cancel
              </button>
            )}
            {!active && script && (["gemini", "bytedance"] as const).filter((v) => v !== run.config.vendors.video).map((v) => (
              <button key={v} className="btn btn-sm" title="New run with the same script, references and storyboard; only the clips are made again"
                onClick={async () => {
                  setActionError(null);
                  try {
                    const r = await api<{ runId: string }>(`/api/director/runs/${id}/rerun-video`, { method: "POST", json: { video: v } });
                    window.location.href = `/director/${r.runId}`;
                  } catch (e) {
                    setActionError((e as Error).message);
                  }
                }}>
                <Play size={14} /> Same storyboard → {v === "gemini" ? "Gemini Omni" : "Seedance"} video
              </button>
            ))}
            {!active && run.status === "completed" && (
              <button className="btn btn-sm" onClick={() => act(`/api/director/runs/${id}/restitch`)} title="Join the current clips again with ffmpeg; no model calls, $0">
                <RefreshCw size={14} /> Re-stitch ($0)
              </button>
            )}
            {!active && run.status === "completed" && (
              <Link className="btn btn-sm btn-primary" href={`/editor/${id}`} title="Open this run's clips in the video editor (ffmpeg only, $0)">
                <Scissors size={14} /> Open in editor
              </Link>
            )}
            {!active && ["failed", "cancelled", "aborted_budget"].includes(run.status) && (
              <button className="btn btn-sm btn-primary" onClick={() => act(`/api/director/runs/${id}/resume`)} title="Finished steps are kept and not paid for again">
                <Play size={14} /> Resume
              </button>
            )}
          </>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2 text-xs text-muted">
        {(["script", "image", "video"] as const).map((k) => (
          <span key={k} className="flex items-center gap-1">
            {k}: <VendorChip vendor={vendors[k].vendor} small /> <span className="text-slate-500">{run.config.models[k]}</span>
            {vendors[k].mock && <span className="chip border-line text-muted">mock</span>}
          </span>
        ))}
      </div>
      <div className="mb-6"><StepRail phase={run.phase} status={run.status} /></div>

      {run.error && <div className="mb-4"><Notice tone="bad">{run.error}</Notice></div>}
      {actionError && <div className="mb-4"><Notice tone="bad">{actionError}</Notice></div>}

      {/* ------------------------------------------------------------ final ad + human review */}
      <FinalAd runId={id} run={run} script={script} scriptOriginal={data.scriptOriginal ?? {}} units={shots} stitch={finalStitch} stitches={stitches} notes={notes} active={active} onAction={reload} setError={setActionError} aspectRatio={data.brief?.aspectRatio} />

      {/* ------------------------------------------------------------ script */}
      {script && (
        <section className="mb-8">
          <h2 className="mb-1 text-lg font-semibold text-white">1 · Director&apos;s script: {script.title}</h2>
          <p className="mb-3 text-sm text-muted">{script.logline} · tagline: “{script.tagline}”{script.grade && <> · colour grade: {script.grade}</>}</p>
          {script.locations?.some((l: any) => l.layout) && (
            <div className="mb-3 grid gap-2 md:grid-cols-2">
              {script.locations.map((l: any) => (
                <div key={l.id} className="card p-3 text-xs">
                  <div className="font-medium text-white">Floor plan · {l.name}</div>
                  <p className="mt-1 text-slate-300">{l.layout}</p>
                  {l.lighting && <p className="mt-1 text-muted">Light: {l.lighting}</p>}
                </div>
              ))}
            </div>
          )}
          {script.timing?.draftIssues?.length > 0 && (
            <div className="mb-3 rounded-lg border border-line p-3 text-xs">
              <div className="mb-1 font-medium text-white">Timing review: the director&apos;s first draft rushed beats{script.timing.afterRevision.length ? "; the code enforced natural action times after the revision" : " and was revised"}</div>
              {script.timing.squeezed?.length > 0 && (
                <p className="mb-1 text-red-300">
                  The actions alone are longer than the ad, so {script.timing.squeezed.join(", ")} {script.timing.squeezed.length > 1 ? "were" : "was"} cut shorter than {script.timing.squeezed.length > 1 ? "their actions" : "its action"}.
                </p>
              )}
              <ul className="list-disc pl-4 text-muted">
                {script.timing.draftIssues.map((x: string, k: number) => (
                  <li key={k}>{x}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="mb-3 grid gap-2 text-sm md:grid-cols-4">
            {(["hook", "build", "payoff", "close"] as const).map((b) => (
              <div key={b} className="card p-3">
                <div className="label">{b}</div>
                <div className="text-slate-200">{script.story[b]}</div>
              </div>
            ))}
          </div>
          <div className="card overflow-x-auto">
            <table className="w-full min-w-[980px] text-sm">
              <thead className="text-left text-xs uppercase text-muted">
                <tr>
                  <th className="px-3 py-2">Shot</th>
                  <th className="px-3 py-2">Who / where</th>
                  <th className="px-3 py-2">Action</th>
                  <th className="px-3 py-2">Camera</th>
                  <th className="px-3 py-2">Light / sound</th>
                  <th className="px-3 py-2">Cut to next</th>
                </tr>
              </thead>
              <tbody>
                {script.shots.map((s: any) => (
                  <tr key={s.id} className="border-t border-line align-top">
                    <td className="px-3 py-2"><div className="font-medium text-white">{s.id}</div><div className="text-xs text-muted">{s.beat} · {s.screenSec ?? s.durationSec}s on screen</div>{s.actionSec != null && <div className="text-[11px] text-slate-500">action {s.actionSec}s at natural speed</div>}<div className="text-[11px] text-slate-500">from a {s.durationSec}s clip @ {s.editIn ?? 0}s</div></td>
                    <td className="px-3 py-2 text-xs">
                      <div>{s.characterIds.map((c: string) => script.characters.find((x: any) => x.id === c)?.name ?? c).join(", ") || "no people"}</div>
                      <div className="text-muted">{script.locations.find((l: any) => l.id === s.locationId)?.name}</div>
                      {s.productVisible && <div className="text-accent">product in shot</div>}
                    </td>
                    <td className="px-3 py-2 text-xs text-slate-300">
                      {s.action}
                      {s.blocking && <div className="mt-1 text-sky-300/80">blocking: {s.blocking}</div>}
                      <div className="mt-1 text-muted">start: {s.startState}</div>
                      <div className="text-muted">end: {s.endState}</div>
                    </td>
                    <td className="px-3 py-2 text-xs">{s.camera.framing}, {s.camera.angle}, {s.camera.lens}<div className="text-accent">{s.camera.movement}</div></td>
                    <td className="px-3 py-2 text-xs text-muted">{s.lighting}<div className="mt-1">🔊 {s.sound}</div></td>
                    <td className="px-3 py-2 text-xs"><span className="chip border-line">{CUT_LABEL[s.cutToNext] ?? s.cutToNext}</span>{s.cutNote && <div className="mt-1 text-muted">{s.cutNote}</div>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* ------------------------------------------------------------ references */}
      {references.length > 0 && (
        <section className="mb-8">
          <h2 className="mb-1 text-lg font-semibold text-white">2–3 · References and check A</h2>
          <p className="mb-3 text-sm text-muted">Your photos are used as they are. Everything else is generated, checked against the script, and made once more if the check fails.</p>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {references.map((r: any) => (
              <div key={`${r.kind}:${r.id}`}>
                <CheckedImage title={`${r.kind}: ${r.name}`} subtitle={r.detail} data={r} aspect={r.kind === "location" ? "aspect-video" : "aspect-square"} />
                {r.sheet && (
                  <details className="card mt-2 p-3 text-xs">
                    <summary className="cursor-pointer text-slate-300">Text character sheet (for video models)</summary>
                    <p className="mt-2 text-slate-300">{r.sheet.sheet}</p>
                    <p className="mt-1 text-muted">Never changes: {r.sheet.keyFeatures.join(" · ")}</p>
                  </details>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* ------------------------------------------------------------ storyboard */}
      {storyboard?.length > 0 && (
        <section className="mb-8">
          <h2 className="mb-1 text-lg font-semibold text-white">5 · Storyboard</h2>
          <p className="mb-3 text-sm text-muted">The whole ad as numbered sketch panels, one per shot. Each video take gets its own panels and its neighbours&apos; as a loose guide; looks come from the reference photos.</p>
          <div className="grid gap-4 md:grid-cols-2">
            {storyboard.map((b: any) => (
              <CheckedImage key={b.sheet} title={`Storyboard sheet ${b.sheet}`} data={b} aspect={data.brief?.aspectRatio === "9:16" ? "aspect-[9/16]" : "aspect-video"} />
            ))}
          </div>
        </section>
      )}

      {/* ------------------------------------------------------------ shots */}
      {shots.length > 0 && (
        <section className="mb-8">
          <h2 className="mb-1 text-lg font-semibold text-white">4–7 · Shots: take prompt, storyboard panel, video</h2>
          <div className="flex flex-col gap-4">
            {shots.map((s: any) => (
              <ShotCard key={s.shot.id} s={s} squeezed={script?.timing?.squeezed ?? []} />
            ))}
          </div>
        </section>
      )}

      {/* ------------------------------------------------------------ cost */}
      <section className="mb-8">
        <h2 className="mb-2 text-lg font-semibold text-white">Cost by step</h2>
        <div className="card overflow-x-auto p-3">
          <table className="w-full text-sm">
            <tbody>
              {Object.entries(costByStep as Record<string, number>).map(([k, v]) => (
                <tr key={k} className="border-t border-line first:border-0">
                  <td className="py-1.5 text-slate-300">{k}</td>
                  <td className="py-1.5 text-right text-muted">{data.steps.filter((x: any) => x.step === k).length} calls</td>
                  <td className="py-1.5 text-right">{usd(v)}</td>
                </tr>
              ))}
              <tr className="border-t border-line font-semibold">
                <td className="py-1.5 text-white">Total</td>
                <td />
                <td className="py-1.5 text-right text-white">{usd(run.spendUsd)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

function ShotCard({ s, squeezed = [] }: { s: any; squeezed?: string[] }) {
  const failedVideos = s.videos.filter((v: any) => v.status === "refused" || v.status === "failed");
  const running = s.videos.some((v: any) => v.status === "running");
  return (
    <div className="card p-4" data-testid="director-shot">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="font-medium text-white">
          {s.scene ? `Scene ${s.shot.id} (shots ${s.scene.shotIds.join(", ")}) · one take` : `${s.shot.id} · ${s.shot.beat}`} · {s.shot.screenSec ?? s.shot.durationSec}s on screen <span className="text-sm font-normal text-muted">(clip {s.shot.durationSec}s, kept from {s.shot.editIn ?? 0}s)</span> <span className="text-sm font-normal text-muted">· {s.shot.camera.movement}</span>
        </div>
        <span className="chip border-line text-muted">→ {CUT_LABEL[s.shot.cutToNext] ?? s.shot.cutToNext}</span>
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <CheckedImage title={s.keyframe?.choice?.source === "storyboard" ? "Storyboard panel (guide)" : "Keyframe (guide)"} subtitle={s.shot.startState} data={s.keyframe} />
        <div className="card overflow-hidden">
          <div className="aspect-video bg-bg">
            {s.currentClip ? <video src={media(s.currentClip.path)} controls className="h-full w-full" /> : <div className="flex h-full items-center justify-center text-xs text-muted">{running ? "generating video…" : "waiting"}</div>}
          </div>
          <div className="p-3 text-xs">
            {s.currentClip && (
              <div className="text-slate-300">
                {s.currentClip.seconds}s · input: <span className="text-white">{s.currentClip.inputs}</span> · <DownloadLink path={s.currentClip.path} name={`${s.scene ? "scene" : "shot"}-${s.shot.id}`} label="Download video" />
                {s.currentClip.refused?.length > 0 && <div className="mt-1 text-orange-300">Refused first: {s.currentClip.refused.join(" → ")}</div>}
              </div>
            )}
            {failedVideos.map((v: any) => (
              <p key={v.key} className={`mt-1 ${v.status === "refused" ? "text-orange-300" : "text-red-300"}`}>
                {v.reroll ? "re-roll " : ""}attempt {v.attempt} {v.status}: {v.error}
              </p>
            ))}
            {s.videos.some((v: any) => v.reroll) && <p className="mt-1 text-violet-300">Re-rolled after a human note</p>}
            {s.currentClip?.reason && (
              <p className={`mt-1 ${s.currentClip.productOk === false ? "text-red-300" : s.currentClip.flagged ? "text-amber-300" : s.currentClip.passed ? "text-emerald-300" : "text-muted"}`}>
                Video check: {s.currentClip.reason}
              </p>
            )}
            {(s.scene?.shotIds ?? [s.shot.id]).some((id: string) => squeezed.includes(id)) && (
              <p className="mt-1 text-red-300">Timing: {s.scene ? "a shot in this take" : "this shot"} was cut shorter than its action to fit the ad&apos;s length, so the end of its action may be cut off.</p>
            )}
            {s.currentClip?.checkItems?.filter((x: any) => !x.ok).map((x: any, k: number) => (
              <p key={k} className="text-amber-200/90">✗ {x.item} · {x.note}</p>
            ))}
            {s.edit && (
              <p className="mt-1 text-sky-300">
                Editor&apos;s cut: {(s.edit.segments ?? [{ editIn: s.edit.editIn, screenSec: s.edit.screenSec }]).map((g: any) => `${g.editIn}s→${(g.editIn + g.screenSec).toFixed(2)}s`).join(" + ")} ({s.edit.screenSec}s) · <span className="text-muted">{s.edit.reason}</span>
              </p>
            )}
          </div>
        </div>
        <div className="text-xs">
          {s.plan ? (
            <div className="flex flex-col gap-2">
              <div>
                <div className="label">Video prompt</div>
                <p className="text-slate-300">{s.plan.videoPrompt}</p>
              </div>
              {s.plan.continuityIn && <p className="text-muted">↤ continues: {s.plan.continuityIn}</p>}
              {s.plan.continuityOut && <p className="text-muted">↦ hands over: {s.plan.continuityOut}</p>}
              <details>
                <summary className="cursor-pointer text-muted">Storyboard panel</summary>
                <p className="mt-1 text-slate-400">{s.plan.keyframePrompt}</p>
              </details>
              {s.videos.length > 0 && (
                <details>
                  <summary className="cursor-pointer text-muted">Exact video prompts sent ({s.videos.length})</summary>
                  {s.videos.map((v: any) => (
                    <pre key={v.key} className="mt-1 whitespace-pre-wrap break-words text-[11px] text-slate-400">
                      [{v.key}] {v.prompt}
                    </pre>
                  ))}
                </details>
              )}
            </div>
          ) : (
            <p className="text-muted">Script not written yet.</p>
          )}
        </div>
      </div>
    </div>
  );
}

function FinalAd({ runId, run, script, scriptOriginal, units, stitch, stitches, notes, active, onAction, setError, aspectRatio }: any) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [selected, setSelected] = useState("");
  const [now, setNow] = useState(0);
  const [seek, setSeek] = useState<{ t: number; n: number } | null>(null);
  const [mode, setMode] = useState<Record<string, string>>({});
  // the note opened in the scene editor with "Go to" (its id; the note itself is read fresh from the list)
  const [openNoteId, setOpenNoteId] = useState<string | null>(null);
  const openNote = notes.find((n: any) => n.id === openNoteId) ?? null;
  // bumped by "Go to" / "Edit": the scene editor scrolls into view and takes the cursor
  const [focus, setFocus] = useState(0);
  const aspect = aspectRatio === "9:16" ? "aspect-[9/16]" : "aspect-video";

  // shot boundaries in the stitched ad, so a timestamp maps to a shot
  const bounds = useMemo(() => {
    let t = 0;
    // shots or scenes as they appear in the stitched ad (the editor's cut when there is one)
    return (units?.length ? units : (script?.shots ?? []).map((shot: any) => ({ shot }))).map((u: any) => {
      const s = u.shot;
      const len = u.edit?.screenSec ?? s.screenSec ?? s.durationSec;
      const editIn = u.edit?.segments?.[0]?.editIn ?? u.edit?.editIn ?? s.editIn ?? 0;
      const b: SceneBound = { id: s.id, from: Math.round(t * 10) / 10, to: Math.round((t + len) * 10) / 10, editIn };
      t += len;
      return b;
    });
  }, [script, units]);

  // the notes grouped by scene, in the order the scenes play
  const noteGroups = useMemo(() => {
    const order = (id: string) => {
      const k = bounds.findIndex((b: SceneBound) => b.id === id);
      return k < 0 ? 999 : k;
    };
    const ids = [...new Set<string>(notes.map((n: any) => n.shotId))].sort((a, b) => order(a) - order(b));
    return ids.map((id) => ({ id, notes: notes.filter((n: any) => n.shotId === id) }));
  }, [notes, bounds]);
  const sel = selected || bounds[0]?.id || "";
  const selUnit = units?.find((u: any) => u.shot.id === sel);
  const selBound = bounds.find((b: SceneBound) => b.id === sel);
  // pausing the ad opens the scene under the playhead, at the same moment of its own clip
  const onAdPause = () => {
    const t = videoRef.current?.currentTime ?? 0;
    const hit = bounds.find((b: SceneBound) => t >= b.from && t < b.to);
    if (!hit) return;
    setSelected(hit.id);
    setSeek({ t: Math.round((hit.editIn + (t - hit.from)) * 10) / 10, n: Date.now() });
  };
  const pick = (b: SceneBound) => {
    setOpenNoteId(null);
    setSelected(b.id);
    if (videoRef.current) videoRef.current.currentTime = b.from;
    setSeek({ t: b.editIn, n: Date.now() });
  };
  // one re-roll per scene: the server puts every open note of the scene into the same take
  // a scene whose script was rewritten gets a new storyboard panel by default (the old one shows the old script)
  const scriptEdited = (sceneId: string) => {
    const u = (units ?? []).find((x: any) => x.shot.id === sceneId);
    const ids: string[] = u?.scene?.shotIds ?? [sceneId];
    return ids.some((k) => run.config?.scriptEdits?.[k]);
  };
  const modeOf = (sceneId: string) => mode[sceneId] ?? (scriptEdited(sceneId) ? "keyframe" : "video");
  // one re-roll per scene: the scene's script as it is now, with every open note of the scene
  const reroll = async (sceneId: string, how?: string) => {
    try {
      await api(`/api/director/runs/${runId}/reroll`, { method: "POST", json: { unitId: sceneId, mode: how ?? modeOf(sceneId) } });
      onAction();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  // opens the note's scene in the scene editor, at the moment it marks
  const goToNote = (n: any, scroll = true) => {
    const b = bounds.find((x: SceneBound) => x.id === n.shotId);
    setOpenNoteId(n.id);
    setSelected(n.shotId);
    if (scroll) setFocus(Date.now());
    if (b && videoRef.current) videoRef.current.currentTime = b.from + Math.max(0, (n.detail?.clipTimeSec ?? b.editIn) - b.editIn);
    setSeek({ t: n.detail?.clipTimeSec ?? b?.editIn ?? 0, n: Date.now() });
  };
  const remove = async (noteId: string) => {
    try {
      await api(`/api/director/runs/${runId}/notes/${noteId}`, { method: "DELETE" });
      onAction();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <section className="mb-8 grid gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <div className="card overflow-hidden">
        <div className="aspect-video bg-black">
          {stitch?.output?.path ? (
            <video ref={videoRef} key={stitch.output.path} src={media(stitch.output.path)} controls className="h-full w-full" data-testid="director-final" onPause={onAdPause} onTimeUpdate={(e) => setNow(e.currentTarget.currentTime)} />
          ) : (
            <div className="flex h-full items-center justify-center text-sm text-muted">{run.status === "running" ? "The ad appears here when every shot is done." : stitches.at(-1)?.error ?? "No final ad."}</div>
          )}
        </div>
        {stitch?.output && (
          <div className="flex flex-wrap gap-1.5 p-3 text-xs text-muted">
            <span>8 · Stitch v{stitch.version}</span>
            <span>· {stitch.output.seconds?.toFixed?.(1)}s of shots</span>
            {stitch.output.packshot && <span>· closing product shot: {stitch.output.packshot}</span>}
            <span>· end card: {stitch.output.endCard}</span>
            <span className="ml-auto"><DownloadLink path={stitch.output.path} name={`${run.name}-final-v${stitch.version}`} label="Download full ad" /></span>
            {stitch.output.transitions?.map((t: string, i: number) => (
              <span key={i} className="chip border-line">{t}</span>
            ))}
          </div>
        )}
        {bounds.length > 0 && (
          <div className="px-3 pb-3">
            <SceneTimeline bounds={bounds} units={units ?? []} now={now} selected={sel} onSelect={pick} />
            <p className="mt-1 text-[11px] text-muted">Click a scene, or pause the ad inside one, to review it on the right. The closing product shot and the end card come after the last scene.</p>
          </div>
        )}
      </div>

      <div className="card p-4">
        <h2 className="mb-1 font-semibold text-white">9 · Human review</h2>
        <p className="mb-3 text-xs text-muted">Scrub the scene to the bad moment, draw a box around what is wrong and say what to change. Re-roll makes only that scene again (your note, the spot and any image you add go into its prompt and its check) and re-stitches the ad.</p>
        <SceneEditor
          runId={runId}
          unit={selUnit}
          bound={selBound}
          aspect={aspect}
          seek={seek}
          onAdded={onAction}
          setError={setError}
          note={openNote}
          onNoteDone={() => setOpenNoteId(null)}
          sceneNotes={notes.filter((n: any) => n.shotId === sel)}
          onOpenNote={(id) => {
            const n = notes.find((x: any) => x.id === id);
            if (n) goToNote(n, false);
          }}
          focus={focus}
        />
        {selUnit && script && (
          <div className="mt-2">
            <SceneScript
              runId={runId}
              unit={selUnit}
              script={script}
              edits={run.config?.scriptEdits ?? {}}
              original={scriptOriginal}
              sceneNotes={notes.filter((n: any) => n.shotId === sel)}
              fix={run.config?.sceneFixes?.[sel]}
              active={active}
              onSaved={onAction}
              onReroll={(u, how) => reroll(u, how)}
              setError={setError}
            />
          </div>
        )}
        <ul className="mt-3 flex flex-col gap-2" data-testid="note-groups">
          {noteGroups.map((g) => {
            const pending = g.notes.filter((n: any) => n.status === "open" || n.status === "failed");
            return (
              <li key={g.id} className={`rounded-lg border p-2 text-xs ${g.id === sel ? "border-sky-700" : "border-line"}`}>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="font-medium text-white">
                    {g.id} <span className="font-normal text-muted">· {g.notes.length} note{g.notes.length > 1 ? "s" : ""}</span>
                  </span>
                </div>
                <ol className="flex flex-col gap-1.5">
                  {g.notes.map((n: any, i: number) => (
                    <li key={n.id} className={`rounded p-1.5 ${n.id === openNoteId ? "bg-sky-950/50 ring-1 ring-sky-500" : ""}`}>
                      <div className="flex items-start gap-2">
                        <span className="mt-0.5 rounded bg-sky-500 px-1 text-[10px] font-semibold text-black">{i + 1}</span>
                        <div className="flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {n.timeSec != null && <span className="text-muted">@ {n.timeSec}s in the ad</span>}
                            {n.status === "scripted" ? (
                              <span className="chip border-sky-700 text-sky-300" title="Fix scene wrote this note into the scene's script; the take follows the script, not the note">in the script</span>
                            ) : (
                              <StatusBadge status={n.status === "rerolled" ? "completed" : n.status === "rerolling" ? "running" : n.status === "failed" ? "failed" : "pending"} />
                            )}
                            <span className="ml-auto flex gap-1">
                              <button className="btn btn-sm" onClick={() => goToNote(n)} title="Open this note in the scene editor above, at its moment">
                                {n.status === "open" || n.status === "failed" ? <Pencil size={12} /> : <Crosshair size={12} />} {n.status === "open" || n.status === "failed" ? "Edit" : "Go to"}
                              </button>
                              {n.status === "open" && (
                                <button className="btn btn-sm" onClick={() => remove(n.id)} aria-label="Delete note">
                                  <Trash2 size={12} />
                                </button>
                              )}
                            </span>
                          </div>
                          <p className="mt-1 whitespace-pre-wrap text-slate-300">{n.text}</p>
                          {(n.detail?.framePath || n.detail?.ref) && (
                            <div className="mt-1 flex flex-wrap items-center gap-2">
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              {n.detail.framePath && <img src={media(n.detail.framePath)} alt="marked frame" className="h-14 rounded" title={`marked at ${n.detail.clipTimeSec}s of the clip`} />}
                              {n.detail.ref && (
                                <span className="flex items-center gap-1 text-muted">
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img src={media(n.detail.ref.path)} alt="reference" className="h-14 w-14 rounded object-cover" />
                                  {n.detail.ref.label}
                                  {n.detail.ref.scope === "all" && <span className="chip border-sky-700 text-sky-300">every scene</span>}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </li>
                  ))}
                </ol>
                {pending.length > 0 && (
                  <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-line pt-2">
                    <select className="field !w-auto !py-1 text-xs" value={modeOf(g.id)} onChange={(e) => setMode({ ...mode, [g.id]: e.target.value })} aria-label="What to re-make">
                      <option value="video">new clip from the same storyboard panel</option>
                      <option value="keyframe">new storyboard panel + new clip</option>
                      <option value="video-no-keyframe">new clip without its panel (the panel is wrong; no image cost)</option>
                    </select>
                    <button className="btn btn-sm" disabled={active} onClick={() => reroll(g.id)}>
                      <RefreshCw size={12} /> Re-roll {g.id}
                      {pending.length > 1 ? ` (${pending.length} notes, one take)` : ""}
                      {((e) => (e ? ` · ~${(e.video + (modeOf(g.id) === "keyframe" ? e.panel : 0)).toFixed(2)}` : ""))((units ?? []).find((u: any) => u.shot.id === g.id)?.rerollEstimate)}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {notes.length === 0 && <p className="mt-2 text-xs text-muted">No notes yet. Latency of a shot re-roll: one video clip ({secs(60000)}–{secs(300000)} for real models).</p>}
      </div>
    </section>
  );
}
