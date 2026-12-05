"use client";
import Link from "next/link";
import { useState } from "react";
import { api, pct, useFetch, usd, when } from "@/lib/client";
import { EmptyState, ErrorBox, LoadingBlock, Notice, PageHeader, Stat, StatusBadge, VendorChip } from "@/components/ui";
import { STAGES } from "@/lib/pipeline/stages";
import type { Vendor } from "@/config/models";

export default function Dashboard() {
  const runs = useFetch<any[]>("/api/runs");
  const settings = useFetch<any>("/api/settings");
  const lb = useFetch<any>("/api/leaderboard");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function loadDemo() {
    setBusy(true);
    setMsg(null);
    try {
      await api("/api/demo", { method: "POST" });
      runs.reload();
      lb.reload();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const loading = runs.loading || settings.loading || lb.loading;
  const err = runs.error || settings.error || lb.error;
  const budget = settings.data?.monthlyBudgetUsd ?? 0;
  const real = settings.data?.spend?.realUsd ?? 0;
  const sim = settings.data?.spend?.simulatedUsd ?? 0;
  const frac = budget ? Math.min(1, real / budget) : 0;

  return (
    <>
      <PageHeader
        title="Dashboard"
        subtitle="Benchmark OpenAI, Claude and Gemini across every stage of an AI ad-creation pipeline. Humans are the only judges."
        actions={
          <>
            <Link href="/stage-benchmark" className="btn">Stage Benchmark</Link>
            <Link href="/pipeline" className="btn btn-primary">Build a pipeline</Link>
          </>
        }
      />
      {err && <ErrorBox message={err} retry={() => { runs.reload(); settings.reload(); lb.reload(); }} />}
      {loading && !err && <LoadingBlock rows={4} />}
      {!loading && !err && (
        <div className="space-y-6">
          {settings.data?.mockMode && (
            <Notice tone="warn">Mock mode is on: every vendor returns deterministic fake output, so nothing here costs money. Add keys in <Link className="underline" href="/settings">Settings</Link> to run for real.</Notice>
          )}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <div className="card p-4 sm:col-span-2">
              <div className="flex items-baseline justify-between">
                <div className="text-xs uppercase tracking-wide text-muted">Spend this month vs budget</div>
                <div className="text-xs text-muted">cap {usd(budget, 2)}</div>
              </div>
              <div className="mt-1 text-2xl font-semibold text-white">{usd(real, 2)} <span className="text-sm font-normal text-muted">real</span></div>
              <div className="mt-3 h-2 overflow-hidden rounded-full bg-bg" role="progressbar" aria-valuenow={Math.round(frac * 100)} aria-valuemin={0} aria-valuemax={100} aria-label="Budget used">
                <div className={`h-full rounded-full ${frac > 0.85 ? "bg-red-500" : "bg-accent"}`} style={{ width: `${Math.max(frac * 100, real > 0 ? 2 : 0)}%` }} />
              </div>
              <div className="mt-2 text-xs text-muted">Simulated (mock) spend: {usd(sim, 2)}. Not counted against the budget.</div>
            </div>
            <Stat label="Runs" value={runs.data?.length ?? 0} hint="stored in SQLite" />
            <Stat label="Human votes" value={lb.data?.counts?.total ?? 0} hint={`${lb.data?.counts?.skipped ?? 0} skipped (ignored in stats)`} />
          </div>

          <section>
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted">Recent runs</h2>
            {!runs.data?.length ? (
              <EmptyState
                title="No runs yet"
                body="Load a demo run (mock data) to explore the Compare View, or build your own pipeline."
                action={
                  <div className="flex flex-col items-center gap-2">
                    <button className="btn btn-primary" onClick={loadDemo} disabled={busy}>{busy ? "Creating demo…" : "Load demo data"}</button>
                    {msg && <span className="text-xs text-red-300">{msg}</span>}
                  </div>
                }
              />
            ) : (
              <div className="card overflow-x-auto">
                <table className="w-full min-w-[640px] text-sm">
                  <thead className="text-left text-xs uppercase text-muted">
                    <tr><th className="px-4 py-3">Run</th><th className="px-4 py-3">Mode</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Pipelines</th><th className="px-4 py-3">Spend</th><th className="px-4 py-3">Started</th></tr>
                  </thead>
                  <tbody>
                    {runs.data.slice(0, 8).map((r) => (
                      <tr key={r.id} className="border-t border-line hover:bg-panel2/50">
                        <td className="px-4 py-3"><Link className="font-medium text-white hover:text-accent" href={`/runs/${r.id}`}>{r.name}</Link>{r.isDemo && <span className="chip ml-2 border-line text-muted">demo</span>}</td>
                        <td className="px-4 py-3 text-muted">{r.kind === "stage" ? "Stage" : "Pipeline"}</td>
                        <td className="px-4 py-3"><StatusBadge status={r.status} /></td>
                        <td className="px-4 py-3">{r.pipelineCount}</td>
                        <td className="px-4 py-3">{usd(r.spendUsd)}</td>
                        <td className="px-4 py-3 text-muted">{when(r.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section>
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">Leaderboard summary</h2>
              <Link href="/leaderboard" className="text-xs text-accent hover:underline">Full leaderboard →</Link>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {lb.data?.stages?.map((s: any) => {
                const top = s.rows.find((r: any) => r.votes > 0);
                return (
                  <div key={s.stage} className="card p-4">
                    <div className="text-xs text-muted">{(STAGES as any)[s.stage].index}. {(STAGES as any)[s.stage].name}</div>
                    {top ? (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <VendorChip vendor={top.entity as Vendor} />
                        <span className="text-sm text-white">Elo {Math.round(top.elo)}</span>
                        <span className="text-xs text-muted">win {pct(top.winRate)} · {top.votes} votes</span>
                        {top.lowData && <span className="chip border-amber-800 text-amber-300">low data</span>}
                      </div>
                    ) : (
                      <div className="mt-2 text-sm text-slate-500">No votes yet</div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      )}
    </>
  );
}
