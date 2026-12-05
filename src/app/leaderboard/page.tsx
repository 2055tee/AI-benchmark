"use client";
import { useMemo, useState } from "react";
import { CartesianGrid, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis, ZAxis } from "recharts";
import { pct, secs, useFetch, usd } from "@/lib/client";
import { EmptyState, ErrorBox, LoadingBlock, Notice, PageHeader, VendorChip } from "@/components/ui";
import { STAGES } from "@/lib/pipeline/stages";
import type { Vendor } from "@/config/models";

const COLORS: Record<string, string> = { openai: "#10a37f", anthropic: "#d97757", gemini: "#4285f4" };

export default function Leaderboard() {
  const { data, error, loading, reload } = useFetch<any>("/api/leaderboard");
  const [tab, setTab] = useState<"stage" | "pipeline">("stage");

  const scatter = useMemo(() => {
    if (!data) return [];
    const pts: any[] = [];
    if (tab === "stage") {
      for (const s of data.stages) for (const r of s.rows) if (r.winRate != null && r.avgCostUsd != null) pts.push({ x: r.avgCostUsd, y: Math.round(r.winRate * 100), n: r.votes, name: `${r.label} · ${(STAGES as any)[s.stage].short}`, color: COLORS[r.entity] ?? "#f5a524" });
    } else {
      for (const r of data.pipelines) if (r.winRate != null && r.avgCostUsd != null) pts.push({ x: r.avgCostUsd, y: Math.round(r.winRate * 100), n: r.votes, name: r.label, color: "#f5a524" });
    }
    return pts;
  }, [data, tab]);

  const total = data?.counts?.total ?? 0;
  return (
    <>
      <PageHeader title="Leaderboard" subtitle="Ranked by human votes only: Elo and win rate from blind A/B comparisons. Skipped votes are ignored. Rankings with fewer than 5 votes are flagged as low data." />
      {error && <ErrorBox message={error} retry={reload} />}
      {loading && <LoadingBlock rows={4} />}
      {data && (
        <div className="space-y-6">
          <div role="tablist" className="flex w-fit rounded-lg border border-line p-0.5">
            {(["stage", "pipeline"] as const).map((t) => <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`rounded-md px-4 py-1.5 text-sm ${tab === t ? "bg-accent text-black" : "text-slate-300"}`}>{t === "stage" ? "Per stage" : "Full pipelines"}</button>)}
          </div>
          {total === 0 && <EmptyState title="No votes yet" body="Cast blind A/B votes in the Compare View. Rankings appear here as soon as the first vote lands." />}

          {tab === "stage" ? (
            <div className="space-y-5">
              {data.stages.map((s: any) => (
                <section key={s.stage} className="card overflow-x-auto" data-testid={`lb-stage-${s.stage}`}>
                  <div className="flex items-center justify-between px-4 pt-4"><h2 className="text-sm font-semibold text-white">{(STAGES as any)[s.stage].index}. {(STAGES as any)[s.stage].name}</h2><span className="text-xs text-muted">{s.totalVotes} votes</span></div>
                  <Table rows={s.rows} labelOf={(r) => <VendorChip vendor={r.entity as Vendor} />} />
                </section>
              ))}
            </div>
          ) : data.pipelines.length === 0 ? (
            <EmptyState title="No pipelines to rank" body="Run a pipeline benchmark and vote on whole pipelines in the Compare View." />
          ) : (
            <section className="card overflow-x-auto" data-testid="lb-pipelines"><Table rows={data.pipelines} labelOf={(r) => <span className="text-white">{r.label}</span>} /></section>
          )}

          <section className="card p-5">
            <h2 className="text-sm font-semibold text-white">Cost vs quality</h2>
            <p className="mb-3 text-xs text-muted">Human win rate against average cost per {tab === "stage" ? "stage run" : "full pipeline"}. Points with no votes are omitted.</p>
            {scatter.length === 0 ? (
              <div className="py-10 text-center text-sm text-muted">Not enough data yet. Vote on some comparisons first.</div>
            ) : (
              <div className="h-72 w-full" role="img" aria-label="Scatter plot of human win rate versus average cost">
                <ResponsiveContainer>
                  <ScatterChart margin={{ top: 10, right: 20, bottom: 20, left: 0 }}>
                    <CartesianGrid stroke="#262a36" strokeDasharray="3 3" />
                    <XAxis type="number" dataKey="x" name="Avg cost" tickFormatter={(v) => `$${v}`} stroke="#9aa3b5" label={{ value: "Average cost (USD)", position: "insideBottom", offset: -10, fill: "#9aa3b5", fontSize: 12 }} />
                    <YAxis type="number" dataKey="y" name="Win rate" unit="%" domain={[0, 100]} stroke="#9aa3b5" />
                    <ZAxis type="number" dataKey="n" range={[60, 260]} name="Votes" />
                    <Tooltip cursor={{ strokeDasharray: "3 3" }} contentStyle={{ background: "#12141b", border: "1px solid #262a36", borderRadius: 8 }} formatter={(v: any, n: any) => (n === "Avg cost" ? usd(Number(v)) : v)} labelFormatter={() => ""} />
                    <Scatter data={scatter} shape={(p: any) => <circle cx={p.cx} cy={p.cy} r={7} fill={p.payload.color} fillOpacity={0.85} stroke="#0a0b0f"><title>{p.payload.name}</title></circle>} />
                  </ScatterChart>
                </ResponsiveContainer>
              </div>
            )}
          </section>
          <Notice>Cost and latency are measured automatically (not judged). Cost comes from the prices in <code>src/config/models.ts</code>; in mock mode it is simulated.</Notice>
        </div>
      )}
    </>
  );
}

function Table({ rows, labelOf }: { rows: any[]; labelOf: (r: any) => React.ReactNode }) {
  return (
    <table className="mt-2 w-full min-w-[760px] text-sm">
      <thead className="text-left text-xs uppercase text-muted">
        <tr><th className="px-4 py-2">#</th><th className="px-4 py-2">Entry</th><th className="px-4 py-2">Elo</th><th className="px-4 py-2">Win rate</th><th className="px-4 py-2">Votes</th><th className="px-4 py-2">W / L / T / bad</th><th className="px-4 py-2">Stars</th><th className="px-4 py-2">Avg cost</th><th className="px-4 py-2">Avg latency</th></tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={r.entity} className="border-t border-line">
            <td className="px-4 py-2.5 text-muted">{r.votes > 0 ? i + 1 : "–"}</td>
            <td className="px-4 py-2.5">{labelOf(r)}</td>
            <td className="px-4 py-2.5 font-medium text-white">{Math.round(r.elo)}</td>
            <td className="px-4 py-2.5">{pct(r.winRate)}</td>
            <td className="px-4 py-2.5">{r.votes}{r.lowData && <span className="chip ml-2 border-amber-800 bg-amber-950/30 text-amber-300">low data</span>}</td>
            <td className="px-4 py-2.5 text-muted">{r.wins} / {r.losses} / {r.ties} / {r.bothBad}</td>
            <td className="px-4 py-2.5">{r.avgStars != null ? `${r.avgStars.toFixed(1)} ★ (${r.starVotes})` : "—"}</td>
            <td className="px-4 py-2.5">{usd(r.avgCostUsd)}</td>
            <td className="px-4 py-2.5">{secs(r.avgLatencyMs)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
