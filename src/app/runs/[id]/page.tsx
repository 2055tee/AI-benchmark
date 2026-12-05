"use client";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bug, RefreshCw, Square, Swords } from "lucide-react";
import { api, secs, usd, when } from "@/lib/client";
import { Drawer, ErrorBox, LoadingBlock, Notice, PageHeader, StatusBadge, VendorChip } from "@/components/ui";
import { STAGE_ORDER } from "@/config/capabilities";
import { STAGES } from "@/lib/pipeline/stages";
import type { Vendor } from "@/config/models";
import type { MediaItem } from "@/lib/pipeline/repo";

function useRunSnapshot(id: string) {
  const [snap, setSnap] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const load = useCallback(async () => {
    try { setSnap(await api(`/api/runs/${id}`)); setError(null); } catch (e) { setError((e as Error).message); }
  }, [id]);
  useEffect(() => {
    load();
    let es: EventSource | null = null;
    let poll: ReturnType<typeof setInterval> | null = null;
    try {
      es = new EventSource(`/api/runs/${id}/events`);
      es.addEventListener("snapshot", (e) => { setLive(true); try { const d = JSON.parse((e as MessageEvent).data); if (d) setSnap(d); } catch { /* ignore */ } });
      es.onerror = () => { setLive(false); if (!poll) poll = setInterval(load, 2000); };
    } catch { poll = setInterval(load, 2000); }
    return () => { es?.close(); if (poll) clearInterval(poll); };
  }, [id, load]);
  return { snap, error, live, reload: load };
}

const ACTIVE = new Set(["pending", "running"]);

export default function RunView() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { snap, error, live, reload } = useRunSnapshot(id);
  const [nodeId, setNodeId] = useState<string | null>(null);
  const [debug, setDebug] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const stages = useMemo(() => STAGE_ORDER.filter((s) => snap?.nodes.some((n: any) => n.stage === s)), [snap]);
  const nodeById = useMemo(() => new Map<string, any>((snap?.nodes ?? []).map((n: any) => [n.id, n])), [snap]);
  const shared = useMemo(() => {
    const c = new Map<string, number>();
    snap?.pipelines.forEach((p: any) => Object.values(p.nodeMap as Record<string, string>).forEach((nid) => c.set(nid, (c.get(nid) ?? 0) + 1)));
    return c;
  }, [snap]);

  if (error && !snap) return <ErrorBox message={error} retry={reload} />;
  if (!snap) return <LoadingBlock rows={4} />;

  const run = snap.run;
  const total = snap.nodes.length;
  const done = snap.nodes.filter((n: any) => !ACTIVE.has(n.status)).length;
  const running = run.status === "running";
  const staleCount = snap.nodes.filter((n: any) => n.stale).length;
  const node = nodeId ? nodeById.get(nodeId) : null;

  async function act(fn: () => Promise<unknown>) {
    setBusy(true); setErr(null);
    try { await fn(); await reload(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <>
      <PageHeader
        title={run.name}
        subtitle={<span className="flex flex-wrap items-center gap-2"><StatusBadge status={run.status} /><span>{run.kind === "stage" ? "Stage Benchmark" : "Pipeline Benchmark"} · brief “{run.brief?.name}” · started {when(run.createdAt)}</span>{run.isDemo && <span className="chip border-line text-muted">demo</span>}<span className={`chip ${live ? "border-emerald-800 text-emerald-300" : "border-line text-muted"}`}>{live ? "● live" : "○ polling"}</span></span>}
        actions={
          <>
            {running && <button className="btn btn-danger" disabled={busy} onClick={() => act(() => api(`/api/runs/${id}/cancel`, { method: "POST" }))}><Square size={13} /> Cancel run</button>}
            {!running && staleCount > 0 && <button className="btn" disabled={busy} onClick={() => act(async () => { const r = await api(`/api/runs/${id}/rerun`, { method: "POST" }); router.push(`/runs/${r.runId}`); })}><RefreshCw size={13} /> Re-run {staleCount} stale</button>}
            <button className="btn" onClick={() => setDebug(true)}><Bug size={13} /> API log</button>
            <Link className="btn btn-primary" href={`/compare?run=${id}`}><Swords size={13} /> Compare</Link>
          </>
        }
      />
      {err && <div className="mb-3"><Notice tone="bad">{err}</Notice></div>}
      {run.status === "aborted_budget" && <div className="mb-3"><Notice tone="bad">{run.config?.abortReason ?? "The budget guard aborted this run."} Remaining nodes were cancelled.</Notice></div>}
      {staleCount > 0 && <div className="mb-3"><Notice tone="warn">{staleCount} node{staleCount > 1 && "s"} used a prompt version that has since been edited (marked <b>stale</b>). Re-run to regenerate them for all eligible vendors together; unchanged nodes are reused.</Notice></div>}

      <div className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4">
        <div className="card p-4 md:col-span-2">
          <div className="flex justify-between text-xs text-muted"><span>Progress</span><span>{done}/{total} nodes</span></div>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-bg" role="progressbar" aria-valuenow={done} aria-valuemax={total} aria-label="Run progress"><div className="h-full rounded-full bg-accent transition-all" style={{ width: `${total ? (done / total) * 100 : 0}%` }} /></div>
          <div className="mt-2 flex flex-wrap gap-1.5">{Object.entries(snap.counts as Record<string, number>).map(([k, v]) => <span key={k} className="text-xs text-muted">{v} {k}</span>)}</div>
        </div>
        <div className="card p-4"><div className="text-xs text-muted">Spend</div><div className="text-xl font-semibold text-white">{usd(run.spendUsd)}</div><div className="text-xs text-muted">{run.estimate?.estCostUsd ? `est. ${usd(run.estimate.estCostUsd, 2)}` : ""}</div></div>
        <div className="card p-4"><div className="text-xs text-muted">Pipelines</div><div className="text-xl font-semibold text-white">{snap.pipelines.length}</div><div className="text-xs text-muted">{run.estimate ? `est ${usd(run.estimate.estCostUsd, 2)}` : ""}</div></div>
      </div>

      <section className="card overflow-x-auto" aria-label="Pipeline timeline">
        <table className="w-full min-w-[900px] border-separate border-spacing-0 text-sm">
          <thead>
            <tr>
              <th className="sticky left-0 z-10 min-w-[180px] border-b border-line bg-panel px-3 py-3 text-left text-xs uppercase text-muted">Pipeline</th>
              {stages.map((s, i) => (
                <th key={s} className="border-b border-line px-2 py-3 text-left text-xs font-medium text-muted"><span className="text-accent">{STAGES[s].index}</span> {STAGES[s].short}{i < stages.length - 1 && <span className="float-right text-slate-600">→</span>}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {snap.pipelines.map((p: any) => (
              <tr key={p.id} data-testid="pipeline-row">
                <th className="sticky left-0 z-10 border-b border-line bg-panel px-3 py-2 text-left align-top text-sm font-medium text-white">{p.label}</th>
                {stages.map((s) => {
                  const n = nodeById.get(p.nodeMap[s]);
                  return (
                    <td key={s} className="border-b border-line px-2 py-2 align-top">
                      {n ? <NodeCell n={n} media={snap.media?.[n.id] ?? []} shared={shared.get(n.id) ?? 1} onOpen={() => setNodeId(n.id)} /> : <span className="text-xs text-slate-600">—</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <p className="mt-3 text-xs text-muted">Click a node for its exact prompt, images, metrics and retry. Images appear as soon as each one is generated. A failed node blocks only its own downstream nodes; unrelated branches keep running.</p>

      <CostBreakdown snap={snap} stages={stages} nodeById={nodeById} shared={shared} />

      <Drawer open={!!node} onClose={() => setNodeId(null)} title={node ? `${STAGES[node.stage as keyof typeof STAGES].index}. ${STAGES[node.stage as keyof typeof STAGES].name}` : ""}>
        {node && <NodeDetail runId={id} n={node} media={snap.media?.[node.id] ?? []} onRetry={() => act(() => api(`/api/runs/${id}/retry`, { method: "POST", json: { nodeId: node.id } }))} busy={busy} />}
      </Drawer>
      <Drawer open={debug} onClose={() => setDebug(false)} title="API call log (secrets redacted)" width="max-w-3xl">
        {debug && <CallLog runId={id} />}
      </Drawer>
    </>
  );
}

function mediaCaption(m: MediaItem, stage: string): string {
  if (m.kind === "video_final") return "final video";
  if (m.label && m.shotId) return `${m.shotId} · ${m.label}`;
  if (m.label) return m.label;
  if (m.shotId) return `shot ${m.shotId}`;
  return STAGES[stage as keyof typeof STAGES]?.short ?? stage;
}

function NodeThumbs({ media }: { media: MediaItem[] }) {
  const imgs = media.filter((m) => m.kind === "image");
  const final = media.find((m) => m.kind === "video_final") ?? media.find((m) => m.kind === "video");
  if (!imgs.length && !final) return null;
  return (
    <div className="mt-1.5" data-testid="node-thumbs">
      {imgs.length > 0 && (
        <div className="grid grid-cols-2 gap-0.5">
          {imgs.slice(0, 4).map((m) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={m.id} src={m.url} alt="" loading="lazy" className="aspect-video w-full rounded-sm bg-black object-cover" />
          ))}
        </div>
      )}
      {imgs.length > 4 && <div className="mt-0.5 text-[10px] text-muted">+{imgs.length - 4} more</div>}
      {!imgs.length && final && <video src={final.url} muted playsInline preload="metadata" className="aspect-video w-full rounded-sm bg-black object-cover" aria-label="Video preview" />}
    </div>
  );
}

function NodeCell({ n, media, shared, onOpen }: { n: any; media: MediaItem[]; shared: number; onOpen: () => void }) {
  return (
    <button onClick={onOpen} data-testid="node-cell" data-status={n.status} className="w-full min-w-[128px] rounded-lg border border-line bg-bg/60 p-2 text-left transition hover:border-slate-500">
      <div className="flex items-center justify-between gap-1"><VendorChip vendor={n.vendor as Vendor} small /></div>
      <div className="mt-1.5 flex flex-wrap items-center gap-1"><StatusBadge status={n.status} />{n.stale && <span className="chip border-amber-700 text-amber-300">stale</span>}{n.status === "reused" && <span className="chip border-violet-800 text-violet-300">reused</span>}{shared > 1 && <span className="chip border-line text-muted" title="Shared by several pipelines (deduped)">×{shared}</span>}</div>
      {(n.status === "success" || n.status === "reused") && <div className="mt-1 text-[11px] text-muted">{secs(n.latencyMs)} · {usd(n.costUsd)}</div>}
      {n.error && n.status !== "success" && <div className="mt-1 line-clamp-2 text-[11px] text-slate-500">{n.error}</div>}
      <NodeThumbs media={media} />
    </button>
  );
}

function NodeDetail({ runId, n, media, onRetry, busy }: { runId: string; n: any; media: MediaItem[]; onRetry: () => void; busy: boolean }) {
  const [prompts, setPrompts] = useState<any[] | null>(null);
  const load = useRef(false);
  useEffect(() => {
    load.current = true;
    // prompts live on the node; fetch through the compare endpoint of any pipeline containing it
    api(`/api/runs/${runId}`).then(async (s) => {
      const p = s.pipelines.find((pl: any) => Object.values(pl.nodeMap).includes(n.id));
      if (!p) return;
      const c = await api(`/api/compare?pipelines=${p.id}`);
      setPrompts(c.pipelines[0]?.stages[n.stage]?.prompts ?? []);
    }).catch(() => setPrompts([]));
  }, [runId, n.id, n.stage]);
  const canRetry = ["failed", "refused", "cancelled", "blocked"].includes(n.status);
  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center gap-2"><VendorChip vendor={n.vendor} /><StatusBadge status={n.status} />{n.isMock && <span className="chip border-line text-muted">mock</span>}<span className="text-xs text-muted">{n.model} · prompt v{n.promptVersion}</span></div>
      {n.error && <Notice tone={n.status === "refused" ? "warn" : "bad"}>{n.status === "refused" ? "Refused (vendor content policy): " : ""}{n.error}</Notice>}
      <dl className="grid grid-cols-2 gap-2 rounded-lg border border-line p-3">
        <Metric k="Latency" v={secs(n.latencyMs)} /><Metric k="Time to first token" v={secs(n.ttftMs)} />
        <Metric k="Tokens in / out" v={n.tokensIn != null ? `${n.tokensIn} / ${n.tokensOut}` : "—"} /><Metric k="Cost" v={usd(n.costUsd)} />
        <Metric k="Retries" v={String(n.retries)} /><Metric k="Schema valid" v={n.schemaValid == null ? "n/a" : n.schemaValid ? "yes" : "no"} />
      </dl>
      {canRetry && <button className="btn btn-primary" disabled={busy} onClick={onRetry}><RefreshCw size={13} /> Retry this node</button>}
      {media.length > 0 && (
        <div>
          <div className="label">Generated {media.some((m) => m.kind !== "image") ? "media" : "images"} ({media.length})</div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {[...media].sort((a, b) => (a.kind === "video_final" ? -1 : b.kind === "video_final" ? 1 : 0)).map((m) => (
              <figure key={m.id} className={`overflow-hidden rounded-lg border border-line bg-bg ${m.kind === "video_final" ? "sm:col-span-2" : ""}`}>
                {m.kind === "image" ? (
                  <a href={m.url} target="_blank" rel="noreferrer">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={m.url} alt={mediaCaption(m, n.stage)} className="block h-auto w-full" />
                  </a>
                ) : (
                  <video src={m.url} controls playsInline preload="metadata" className="block aspect-video w-full bg-black" />
                )}
                <figcaption className="px-2 py-1 text-[11px] text-muted">{mediaCaption(m, n.stage)}</figcaption>
              </figure>
            ))}
          </div>
        </div>
      )}
      <div>
        <div className="label">Exact prompt sent</div>
        {prompts === null && <div className="skeleton h-24" />}
        {prompts?.length === 0 && <p className="text-xs text-muted">Not started yet.</p>}
        {prompts?.map((p, i) => (
          <div key={i} className="mb-3">
            {p.shotId && <div className="mb-1 text-xs text-accent">shot {p.shotId}</div>}
            <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-bg p-3 text-xs text-slate-300">{p.text}</pre>
          </div>
        ))}
      </div>
    </div>
  );
}
/**
 * Cost per pipeline and per step. A step shared by several pipelines is split equally between them,
 * so the rows add up to what the run paid. Reused steps came from an earlier run and cost nothing here.
 */
function CostBreakdown({ snap, stages, nodeById, shared }: { snap: any; stages: string[]; nodeById: Map<string, any>; shared: Map<string, number> }) {
  const paid = (n: any) => (n?.status === "reused" ? 0 : n?.costUsd ?? 0);
  const rows = snap.pipelines.map((p: any) => {
    const cells = stages.map((s) => {
      const n = nodeById.get(p.nodeMap[s]);
      if (!n) return null;
      const count = shared.get(n.id) ?? 1;
      return { n, share: paid(n) / count, count };
    });
    const total = cells.reduce((a: number, c: any) => a + (c?.share ?? 0), 0);
    const alone = cells.reduce((a: number, c: any) => a + (c?.n.costUsd ?? 0), 0);
    return { p, cells, total, alone };
  });
  const stageTotals = stages.map((s) => {
    const ids = new Set<string>(snap.pipelines.map((p: any) => p.nodeMap[s]).filter(Boolean));
    return [...ids].reduce((a, id) => a + paid(nodeById.get(id)), 0);
  });
  const grand = stageTotals.reduce((a, b) => a + b, 0);
  const st = (s: string) => STAGES[s as keyof typeof STAGES];
  return (
    <section className="card mt-6 overflow-x-auto p-0" aria-label="Cost breakdown" data-testid="cost-breakdown">
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-4 pt-4">
        <h2 className="text-sm font-semibold text-white">Cost per pipeline and step</h2>
        <p className="text-xs text-muted">Shared steps are split equally between the pipelines that use them; reused steps cost nothing in this run.</p>
      </div>
      <table className="mt-3 w-full min-w-[900px] border-separate border-spacing-0 text-xs">
        <thead>
          <tr>
            <th className="sticky left-0 z-10 min-w-[180px] border-b border-line bg-panel px-3 py-2 text-left uppercase text-muted">Pipeline</th>
            {stages.map((s) => <th key={s} className="border-b border-line px-2 py-2 text-right font-medium text-muted"><span className="text-accent">{st(s).index}</span> {st(s).short}</th>)}
            <th className="border-b border-line px-3 py-2 text-right font-semibold text-white">This run</th>
            <th className="border-b border-line px-3 py-2 text-right font-medium text-muted" title="What this pipeline costs on its own: every step at full price, including shared and reused ones">If run alone</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ p, cells, total, alone }: any) => (
            <tr key={p.id} data-testid="cost-row">
              <th className="sticky left-0 z-10 border-b border-line bg-panel px-3 py-2 text-left font-medium text-white">{p.label}</th>
              {cells.map((c: any, i: number) => (
                <td key={stages[i]} className="border-b border-line px-2 py-2 text-right tabular-nums text-slate-200" title={c ? (c.n.status === "reused" ? `Reused from an earlier run (originally ${usd(c.n.costUsd)})` : c.count > 1 ? `${usd(c.n.costUsd)} shared by ${c.count} pipelines` : "") : ""}>
                  {!c ? <span className="text-slate-600">—</span>
                    : c.n.status === "reused" ? <span className="text-violet-300">reused</span>
                    : ["pending", "running"].includes(c.n.status) ? <span className="text-muted">…</span>
                    : <>{usd(c.share)}{c.count > 1 && <span className="text-muted"> ÷{c.count}</span>}</>}
                </td>
              ))}
              <td className="border-b border-line px-3 py-2 text-right font-semibold tabular-nums text-white">{usd(total)}</td>
              <td className="border-b border-line px-3 py-2 text-right tabular-nums text-muted">{usd(alone)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th className="sticky left-0 z-10 bg-panel px-3 py-2 text-left font-semibold text-white">Step total</th>
            {stageTotals.map((t, i) => <td key={stages[i]} className="px-2 py-2 text-right font-semibold tabular-nums text-white">{usd(t)}</td>)}
            <td className="px-3 py-2 text-right font-semibold tabular-nums text-accent" data-testid="cost-grand-total">{usd(grand)}</td>
            <td />
          </tr>
        </tfoot>
      </table>
    </section>
  );
}

const Metric = ({ k, v }: { k: string; v: string }) => (<div><dt className="text-[11px] uppercase text-muted">{k}</dt><dd className="text-slate-100">{v}</dd></div>);

function CallLog({ runId }: { runId: string }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api(`/api/runs/${runId}/calls`).then(setRows).catch((e) => setErr(e.message)); }, [runId]);
  if (err) return <ErrorBox message={err} />;
  if (!rows) return <LoadingBlock rows={3} />;
  if (!rows.length) return <p className="text-sm text-muted">No calls logged yet.</p>;
  return (
    <div className="space-y-2">
      {rows.map((r) => (
        <details key={r.id} className="rounded-lg border border-line bg-bg/50 p-3 text-xs">
          <summary className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-medium text-white">{r.vendor}</span><span className="text-muted">{r.model}</span><span className="text-slate-300">{r.op}</span>
            <span className="text-muted">{secs(r.latencyMs)} · {usd(r.costUsd)}</span>{r.mock ? <span className="chip border-line text-muted">mock</span> : null}{r.error && <span className="chip border-red-800 text-red-300">error</span>}
          </summary>
          <div className="mt-2 space-y-2"><div className="label">Request</div><pre className="whitespace-pre-wrap text-slate-400">{r.request}</pre>{r.response && <><div className="label">Response</div><pre className="whitespace-pre-wrap text-slate-400">{r.response}</pre></>}{r.error && <pre className="whitespace-pre-wrap text-red-300">{r.error}</pre>}</div>
        </details>
      ))}
    </div>
  );
}
