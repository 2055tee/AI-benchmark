"use client";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Download, Eye, EyeOff, FileText, Star } from "lucide-react";
import { api, secs, useFetch, usd } from "@/lib/client";
import { Drawer, EmptyState, ErrorBox, LoadingBlock, Notice, PageHeader, StatusBadge, VendorChip } from "@/components/ui";
import { ColumnVideo, ImageGrid, SyncBar, TextOutput, type PlayerController } from "@/components/stage-output";
import { STAGE_ORDER } from "@/config/capabilities";
import { STAGES } from "@/lib/pipeline/stages";
import type { Vendor } from "@/config/models";

const LETTERS = "ABCDEF";
const hash = (s: string) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);

type Result = "a" | "b" | "tie" | "both_bad" | "skip";

export default function ComparePage() {
  return (
    <Suspense fallback={<LoadingBlock rows={4} />}>
      <Compare />
    </Suspense>
  );
}

function Compare() {
  const router = useRouter();
  const sp = useSearchParams();
  const run = sp.get("run");
  const ids = sp.get("pipelines");
  const query = ids ? `pipelines=${encodeURIComponent(ids)}` : run ? `run=${encodeURIComponent(run)}` : null;
  const { data, error, loading, reload } = useFetch<any>(query ? `/api/compare?${query}` : null);
  const [blind, setBlind] = useState(true);
  const [pair, setPair] = useState<[number, number]>([0, 1]);
  const [promptStage, setPromptStage] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const controllers = useRef(new Map<string, PlayerController>());
  const [ver, setVer] = useState(0);

  // Column order: shuffled deterministically when blind so position never encodes the vendor.
  const cols = useMemo(() => {
    const p: any[] = data?.pipelines ?? [];
    return blind ? [...p].sort((a, b) => hash(a.id) - hash(b.id)) : p;
  }, [data, blind]);

  useEffect(() => { setPair([0, Math.min(1, Math.max(0, cols.length - 1))]); }, [cols.length]);

  const votes: any[] = data?.votes ?? [];
  const sameP = (v: any, a: string, b: string) => (v.a === a && v.b === b) || (v.a === b && v.b === a);
  const stageVote = (stage: string, a: string, b: string) => votes.find((v) => v.kind === "ab" && v.scope === "stage" && v.stage === stage && sameP(v, a, b));
  const pipeVote = (a: string, b: string) => votes.find((v) => v.kind === "ab" && v.scope === "pipeline" && sameP(v, a, b));
  const pipeRevealed = (pid: string) => votes.some((v) => v.kind === "ab" && v.scope === "pipeline" && (v.a === pid || v.b === pid));
  const stageRevealed = (stage: string, pid: string) => pipeRevealed(pid) || votes.some((v) => v.kind === "ab" && v.scope === "stage" && v.stage === stage && (v.a === pid || v.b === pid));
  const starsOf = (pid: string, stage: string | null) => {
    const s = votes.filter((v) => v.kind === "stars" && v.a === pid && (v.stage ?? null) === stage);
    return s.length ? s[s.length - 1].stars : 0;
  };

  const castVote = useCallback(async (scope: "stage" | "pipeline", stage: string | undefined, a: string, b: string, result: Result) => {
    setBusy(true); setErr(null);
    try { await api("/api/votes", { method: "POST", json: { scope, stage, pipelineA: a, pipelineB: b, result } }); await reload(); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }, [reload]);
  const castStars = useCallback(async (scope: "stage" | "pipeline", stage: string | undefined, pid: string, stars: number) => {
    setErr(null);
    try { await api("/api/stars", { method: "POST", json: { scope, stage, pipelineId: pid, stars } }); await reload(); }
    catch (e) { setErr((e as Error).message); }
  }, [reload]);

  // The final video is the headline result, so it comes first; the other stages follow in pipeline order.
  const stages = useMemo(
    () => (["video", ...STAGE_ORDER.filter((s) => s !== "video")] as typeof STAGE_ORDER).filter((s) => cols.some((c) => c.stages[s])),
    [cols],
  );
  const pa = cols[pair[0]];
  const pb = cols[pair[1]];
  const canPair = cols.length >= 2 && pa && pb && pa.id !== pb.id;
  const exportQs = cols.length ? `pipelines=${cols.map((c) => c.id).join(",")}` : "";
  const letter = (i: number) => LETTERS[i] ?? String(i + 1);
  const gridCols = { gridTemplateColumns: `repeat(${Math.max(cols.length, 1)}, minmax(290px, 1fr))` };
  const noVideo = cols.every((c) => !c.stages.video);

  return (
    <>
      <PageHeader
        title="Compare"
        subtitle="Side-by-side pipelines. Blind mode hides vendor names until you vote. Votes are the only quality signal."
        actions={
          <>
            <button className="btn" onClick={() => setPicker(true)}>Choose pipelines</button>
            <button className={`btn ${blind ? "btn-primary" : ""}`} onClick={() => setBlind((b) => !b)} aria-pressed={blind} data-testid="blind-toggle">{blind ? <EyeOff size={14} /> : <Eye size={14} />} Blind mode {blind ? "on" : "off"}</button>
            {exportQs && <><a className="btn" href={`/api/compare/export?${exportQs}&format=json`}><Download size={14} /> JSON</a><a className="btn" href={`/api/compare/export?${exportQs}&format=html`}><FileText size={14} /> HTML report</a></>}
          </>
        }
      />
      {!query && <ChooseRun onPick={(rid) => router.replace(`/compare?run=${rid}`)} />}
      {query && error && <ErrorBox message={error} retry={reload} />}
      {query && loading && !data && <LoadingBlock rows={4} />}
      {query && data && cols.length === 0 && <EmptyState title="No pipelines found" body="That run has no pipelines." action={<button className="btn" onClick={() => setPicker(true)}>Choose pipelines</button>} />}

      {data && cols.length > 0 && (
        <div className="space-y-4">
          {err && <Notice tone="bad">{err}</Notice>}
          {cols.length === 1 && <Notice>Pick at least two pipelines to compare and vote.</Notice>}

          {cols.length > 2 && (
            <div className="card flex flex-wrap items-center gap-3 p-3 text-sm" data-testid="pair-picker">
              <span className="text-muted">Vote on:</span>
              {[0, 1].map((k) => (
                <label key={k} className="flex items-center gap-2">
                  <span className="font-semibold text-accent">{k === 0 ? "A" : "B"}</span>
                  <select className="field !w-auto !py-1" aria-label={`Pipeline ${k === 0 ? "A" : "B"}`} value={pair[k]} onChange={(e) => setPair((p) => (k === 0 ? [Number(e.target.value), p[1]] : [p[0], Number(e.target.value)]))}>
                    {cols.map((c, i) => <option key={c.id} value={i}>Column {letter(i)}{!blind || pipeRevealed(c.id) ? ` — ${c.label}` : ""}</option>)}
                  </select>
                </label>
              ))}
            </div>
          )}

          {!noVideo && <div className="sticky top-14 z-30 lg:top-2"><SyncBar controllers={controllers} version={ver} /></div>}

          <div className="overflow-x-auto pb-2">
            <div style={{ minWidth: `${cols.length * 306}px` }} className="space-y-4">
              {/* column headers */}
              <div className="grid gap-3" style={gridCols}>
                {cols.map((c, i) => {
                  const show = !blind || pipeRevealed(c.id);
                  return (
                    <div key={c.id} className="card p-3" data-testid="compare-column" data-letter={letter(i)}>
                      <div className="flex items-start gap-2">
                        <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-sm font-bold ${[pair[0], pair[1]].includes(i) && cols.length > 2 ? "bg-accent text-black" : "bg-panel2 text-accent"}`}>{letter(i)}</span>
                        <div className="min-w-0">
                          <div className="text-sm font-semibold leading-snug text-white" data-testid="column-title">{show ? c.label : `Pipeline ${letter(i)}`}</div>
                          {!show && <div className="text-[11px] text-muted">Vendors hidden until you vote</div>}
                        </div>
                      </div>
                      <div className="mt-3 grid grid-cols-3 gap-2 text-center" data-testid="metrics-strip">
                        <Mini k="Total cost" v={usd(c.totals.costUsd)} /><Mini k="Total time" v={secs(c.totals.latencyMs)} /><Mini k="Status" v={c.totals.complete ? "complete" : "incomplete"} />
                      </div>
                      <Stars label="Rate the whole pipeline" value={starsOf(c.id, null)} onRate={(n) => castStars("pipeline", undefined, c.id, n)} />
                    </div>
                  );
                })}
              </div>

              {stages.map((stage) => {
                const def = STAGES[stage];
                const a = pa?.stages[stage];
                const b = pb?.stages[stage];
                const identical = !!a && !!b && a.node.id === b.node.id;
                const sv = canPair && a && b ? stageVote(stage, pa.id, pb.id) : undefined;
                const sameVendor = !!a && !!b && a.node.vendor === b.node.vendor;
                // every image on both sides is the brief's upload (replace mode): the same picture, nothing to judge
                const onlyUploads = (x: any) => x?.artifacts?.length > 0 && x.artifacts.every((art: any) => art.meta?.provided);
                const bothUploads = onlyUploads(a) && onlyUploads(b);
                return (
                  <section key={stage} className="space-y-3" data-testid={`stage-row-${stage}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-panel2/60 px-3 py-2">
                      <h2 className="text-sm font-semibold text-white"><span className="mr-1.5 text-accent">{def.index}</span>{def.name}</h2>
                      <div className="flex flex-wrap items-center gap-2">
                        {canPair && a && b && !identical && !sameVendor && !bothUploads && (
                          <VoteBar disabled={busy} voted={sv?.result} aLabel={letter(pair[0])} bLabel={letter(pair[1])} onVote={(r) => castVote("stage", stage, pa.id, pb.id, r)} testId={`vote-${stage}`} />
                        )}
                        {canPair && a && b && identical && <span className="text-xs text-muted">Identical (shared node), nothing to vote on</span>}
                        {canPair && a && b && !identical && sameVendor && !bothUploads && <span className="text-xs text-muted">Same vendor on both sides, no vote</span>}
                        {canPair && a && b && !identical && bothUploads && <span className="text-xs text-muted">Your uploaded image on both sides, no vote</span>}
                        <button className="btn btn-sm" onClick={() => setPromptStage(stage)} data-testid={`prompt-btn-${stage}`}>Prompt used</button>
                      </div>
                    </div>
                    {sv && (
                      <div className="text-xs text-emerald-300" data-testid={`voted-${stage}`}>
                        You voted: {sv.result === "a" ? `${letter(pair[0])} wins` : sv.result === "b" ? `${letter(pair[1])} wins` : sv.result.replace("_", " ")}.
                        {blind && sv.result !== "skip" && <> Revealed: {letter(pair[0])} = {a?.node.vendor && labelFor(a.node.vendor)}, {letter(pair[1])} = {b?.node.vendor && labelFor(b.node.vendor)}.</>}
                      </div>
                    )}
                    <div className="grid gap-3" style={gridCols}>
                      {cols.map((c, i) => {
                        const s = c.stages[stage];
                        if (!s) return <div key={c.id} className="card flex items-center justify-center p-4 text-xs text-slate-600">Not in this pipeline</div>;
                        const show = !blind || stageRevealed(stage, c.id);
                        return (
                          <div key={c.id} className="card flex flex-col gap-3 p-3" data-testid="stage-cell">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5"><span className="text-xs font-bold text-accent">{letter(i)}</span>{show ? <VendorChip vendor={s.node.vendor as Vendor} small /> : <span className="chip border-line text-muted">vendor hidden</span>}</div>
                              <div className="flex items-center gap-1.5">{s.node.stale && <span className="chip border-amber-700 text-amber-300">stale</span>}{s.node.status === "reused" && <span className="chip border-violet-800 text-violet-300">reused</span>}<StatusBadge status={s.node.status} /></div>
                            </div>
                            <Output stage={stage} s={s} registerVideo={(el) => { if (el) controllers.current.set(c.id, el); else controllers.current.delete(c.id); }} onReady={() => setVer((v) => v + 1)} />
                            <div className="mt-auto flex items-center justify-between gap-2 border-t border-line pt-2 text-[11px] text-muted">
                              <span>{secs(s.node.latencyMs)} · {usd(s.node.costUsd)}{s.node.tokensOut ? ` · ${s.node.tokensIn}/${s.node.tokensOut} tok` : ""}{s.node.retries ? ` · ${s.node.retries} retr` : ""}</span>
                              {(s.node.status === "success" || s.node.status === "reused") && <Stars compact label={`Rate ${def.short}, column ${letter(i)}`} value={starsOf(c.id, stage)} onRate={(n) => castStars("stage", stage, c.id, n)} />}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                );
              })}

              {canPair && (
                <section className="card p-4" data-testid="pipeline-vote">
                  <h2 className="mb-2 text-sm font-semibold text-white">Whole-pipeline vote: {letter(pair[0])} vs {letter(pair[1])}</h2>
                  <VoteBar disabled={busy} voted={pipeVote(pa.id, pb.id)?.result} aLabel={letter(pair[0])} bLabel={letter(pair[1])} onVote={(r) => castVote("pipeline", undefined, pa.id, pb.id, r)} testId="vote-pipeline" />
                  {pipeVote(pa.id, pb.id) && (
                    <div className="mt-2 text-xs text-emerald-300" data-testid="pipeline-revealed">
                      Revealed: {letter(pair[0])} = {pa.label}; {letter(pair[1])} = {pb.label}
                    </div>
                  )}
                  <p className="mt-2 text-xs text-muted">Skipped votes are ignored in every statistic. <Link className="text-accent underline" href="/leaderboard">See the leaderboard</Link></p>
                </section>
              )}
            </div>
          </div>
        </div>
      )}

      <PromptDrawer stage={promptStage} onClose={() => setPromptStage(null)} cols={cols} checks={data?.checks ?? {}} blind={blind} revealed={stageRevealed} letter={letter} />
      <Picker open={picker} onClose={() => setPicker(false)} current={ids?.split(",") ?? []} onApply={(sel) => { setPicker(false); router.replace(`/compare?pipelines=${sel.join(",")}`); }} />
    </>
  );
}

function labelFor(v: string) {
  return v === "openai" ? "OpenAI" : v === "anthropic" ? "Claude" : v === "gemini" ? "Gemini" : v;
}

function Mini({ k, v }: { k: string; v: string }) {
  return <div className="rounded-lg bg-bg/60 px-1 py-1.5"><div className="text-[10px] uppercase text-muted">{k}</div><div className="text-xs font-semibold text-white">{v}</div></div>;
}

function Stars({ value, onRate, label, compact }: { value: number; onRate: (n: number) => void; label: string; compact?: boolean }) {
  return (
    <div className={compact ? "flex" : "mt-3 flex items-center gap-2"} role="group" aria-label={label}>
      {!compact && <span className="text-[11px] text-muted">{label}</span>}
      <span className="flex">
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} className="p-0.5" aria-label={`${n} star${n > 1 ? "s" : ""}`} aria-pressed={value === n} onClick={() => onRate(n)}>
            <Star size={compact ? 13 : 15} className={n <= value ? "fill-amber-400 text-amber-400" : "text-slate-600 hover:text-slate-400"} />
          </button>
        ))}
      </span>
    </div>
  );
}

function VoteBar({ onVote, voted, aLabel, bLabel, disabled, testId }: { onVote: (r: Result) => void; voted?: string; aLabel: string; bLabel: string; disabled?: boolean; testId: string }) {
  const opts: { r: Result; label: string }[] = [
    { r: "a", label: `${aLabel} wins` }, { r: "b", label: `${bLabel} wins` }, { r: "tie", label: "Tie" }, { r: "both_bad", label: "Both bad" }, { r: "skip", label: "Skip" },
  ];
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Blind A/B vote" data-testid={testId}>
      {opts.map((o) => (
        <button key={o.r} className={`btn btn-sm ${voted === o.r ? "btn-primary" : ""}`} disabled={disabled || !!voted} onClick={() => onVote(o.r)} data-result={o.r}>{o.label}</button>
      ))}
    </div>
  );
}

function Output({ stage, s, registerVideo, onReady }: { stage: string; s: any; registerVideo: (c: PlayerController | null) => void; onReady: () => void }) {
  const st = s.node.status;
  if (st !== "success" && st !== "reused") {
    return <div className={`rounded-lg border p-3 text-sm ${st === "refused" ? "border-orange-800 bg-orange-950/30 text-orange-200" : "border-line bg-bg/50 text-slate-400"}`}>{st === "refused" ? "Refused by the vendor (content policy). " : st === "blocked" ? "Blocked: an upstream stage did not succeed. " : st === "failed" ? "Failed. " : ""}{s.node.error}</div>;
  }
  if (["characterImage", "productImage", "locationImage", "shotSetting"].includes(stage)) return <ImageGrid single={stage === "productImage"} images={s.artifacts.filter((a: any) => a.kind === "image")} />;
  if (stage === "keyframes") return <ImageGrid images={s.artifacts.filter((a: any) => a.kind === "image")} />;
  if (stage === "video") {
    const card = typeof s.output?.endCard === "string" && s.output.endCard.startsWith("skipped") ? s.output.endCard : null;
    return (
      <>
        <ColumnVideo ref={registerVideo as any} artifacts={s.artifacts.filter((a: any) => a.kind.startsWith("video"))} onReady={onReady} />
        {card && <p className="text-[11px] text-amber-300" data-testid="end-card-skipped">End card {card}</p>}
      </>
    );
  }
  return <TextOutput stage={stage} out={s.output} />;
}

function PromptDrawer({ stage, onClose, cols, checks, blind, revealed, letter }: { stage: string | null; onClose: () => void; cols: any[]; checks: Record<string, any>; blind: boolean; revealed: (stage: string, pid: string) => boolean; letter: (i: number) => string }) {
  const c = stage ? checks[stage] : null;
  const isStageRun = cols[0]?.runKind === "stage";
  return (
    <Drawer open={!!stage} onClose={onClose} title={stage ? `Prompt used: ${STAGES[stage as keyof typeof STAGES].name}` : ""} width="max-w-2xl">
      {stage && c && (
        <div className="space-y-4 text-sm">
          <div className="space-y-2" data-testid="prompt-checks">
            <Check ok={c.templateIdentical && c.versionsIdentical} label={`Prompt template identical for all vendors (v${cols.find((x) => x.stages[stage])?.stages[stage].node.promptVersion})`} />
            <Check ok={c.promptIdentical} label="Final prompt text byte-identical for all vendors" neutral={!c.promptIdentical} />
          </div>
          {!c.promptIdentical && <Notice>The template is identical for every vendor. In a pipeline run the filled-in upstream content differs, because each pipeline feeds this stage a different earlier output. That difference is exactly what is being compared.</Notice>}
          {c.mixedModes && <Notice>This comparison mixes Creative and Directed pipelines. Directed prompts add the brief&apos;s Creative direction block after the shared template, so their text is meant to differ.</Notice>}
          {isStageRun && c.promptIdentical && <Notice>Stage Benchmark: every vendor received the identical canonical input and the identical prompt.</Notice>}
          {cols.map((col, i) => {
            const s = col.stages[stage];
            if (!s) return null;
            const show = !blind || revealed(stage, col.id);
            return (
              <div key={col.id} className="rounded-lg border border-line p-3">
                <div className="mb-2 flex items-center gap-2"><span className="font-bold text-accent">{letter(i)}</span>{show ? <VendorChip vendor={s.node.vendor as Vendor} small /> : <span className="text-xs text-muted">vendor hidden until you vote</span>}<span className="text-xs text-muted">prompt v{s.node.promptVersion}</span>{show && s.node.mode === "directed" && <span className="chip border-violet-800 text-violet-300">directed</span>}</div>
                {s.prompts.length === 0 && <p className="text-xs text-muted">No prompt recorded yet.</p>}
                {s.prompts[0] && <details className="mb-2 text-xs"><summary className="cursor-pointer text-muted">System prompt</summary><pre className="mt-1 whitespace-pre-wrap rounded bg-bg p-2 text-slate-400">{s.prompts[0].system}</pre></details>}
                {s.prompts.map((p: any, k: number) => (
                  <div key={k} className="mb-2">{p.shotId && <div className="mb-1 text-[11px] text-accent">shot {p.shotId}</div>}<pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-bg p-3 text-xs text-slate-300">{p.text}</pre></div>
                ))}
              </div>
            );
          })}
        </div>
      )}
    </Drawer>
  );
}

function Check({ ok, label, neutral }: { ok: boolean; label: string; neutral?: boolean }) {
  return <div className={`flex items-start gap-2 rounded-lg border px-3 py-2 ${ok ? "border-emerald-800 bg-emerald-950/30 text-emerald-200" : neutral ? "border-line bg-panel2 text-slate-300" : "border-red-800 bg-red-950/30 text-red-300"}`}><span>{ok ? "✓" : neutral ? "≠" : "✗"}</span><span>{label}{!ok && neutral ? ": differs (see note)" : ""}</span></div>;
}

function ChooseRun({ onPick }: { onPick: (id: string) => void }) {
  const { data, error, loading, reload } = useFetch<any[]>("/api/runs");
  if (loading) return <LoadingBlock />;
  if (error) return <ErrorBox message={error} retry={reload} />;
  if (!data?.length) return <EmptyState title="Nothing to compare yet" body="Run a pipeline benchmark first, or load the demo from the Dashboard." action={<Link className="btn btn-primary" href="/">Go to Dashboard</Link>} />;
  return (
    <div className="card divide-y divide-line">
      <div className="px-4 py-3 text-sm text-muted">Choose a run to compare its pipelines:</div>
      {data.slice(0, 12).map((r) => <button key={r.id} onClick={() => onPick(r.id)} className="flex w-full items-center justify-between px-4 py-3 text-left text-sm hover:bg-panel2/60"><span className="text-white">{r.name}</span><span className="text-xs text-muted">{r.pipelineCount} pipelines</span></button>)}
    </div>
  );
}

function Picker({ open, onClose, current, onApply }: { open: boolean; onClose: () => void; current: string[]; onApply: (ids: string[]) => void }) {
  const runs = useFetch<any[]>(open ? "/api/runs" : null);
  const [runId, setRunId] = useState("");
  const [sel, setSel] = useState<string[]>(current);
  const snap = useFetch<any>(open && runId ? `/api/runs/${runId}` : null);
  useEffect(() => { if (open) setSel(current); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (open && !runId && runs.data?.[0]) setRunId(runs.data[0].id); }, [open, runs.data, runId]);
  return (
    <Drawer open={open} onClose={onClose} title="Choose pipelines (2–6)">
      <div className="space-y-4">
        {runs.loading && <LoadingBlock rows={2} />}
        {runs.data && (
          <div><label className="label" htmlFor="pk-run">Run</label><select id="pk-run" className="field" value={runId} onChange={(e) => setRunId(e.target.value)}>{runs.data.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></div>
        )}
        {snap.loading && <LoadingBlock rows={2} />}
        {snap.data?.pipelines.map((p: any) => (
          <label key={p.id} className="flex cursor-pointer items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm">
            <input type="checkbox" className="accent-amber-400" checked={sel.includes(p.id)} onChange={(e) => setSel((c) => (e.target.checked ? [...c, p.id].slice(0, 6) : c.filter((x) => x !== p.id)))} />{p.label}
          </label>
        ))}
        <p className="text-xs text-muted">You can mix pipelines across runs: pick some here, apply, then reopen to add more from another run.</p>
        <button className="btn btn-primary w-full" disabled={sel.length < 1} onClick={() => onApply(sel)}>Compare {sel.length} pipeline{sel.length !== 1 && "s"}</button>
      </div>
    </Drawer>
  );
}
