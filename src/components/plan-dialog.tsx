"use client";
import { useEffect, useState } from "react";
import { api, secs, usd } from "@/lib/client";
import { LoadingBlock, Modal, Notice } from "@/components/ui";

interface Props {
  open: boolean;
  onClose: () => void;
  request: Record<string, unknown> | null;
  onCreated: (res: { runId: string; runIds: string[] }) => void;
}

/** Pre-run plan screen: pipelines, unique API calls after caching, cost/time estimate, hard budget cap, explicit Confirm. */
export function PlanDialog({ open, onClose, request, onCreated }: Props) {
  const [plan, setPlan] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [cap, setCap] = useState(5);
  const [maxP, setMaxP] = useState(24);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (!open || !request) { setPlan(null); return; }
    let dead = false;
    setErr(null); setLoading(true);
    api("/api/plan", { method: "POST", json: { ...request, runCapUsd: cap, maxPipelines: maxP } })
      .then((p) => !dead && setPlan(p))
      .catch((e) => !dead && setErr((e as Error).message))
      .finally(() => !dead && setLoading(false));
    return () => { dead = true; };
  }, [open, request, cap, maxP]);

  const nBriefs = Array.isArray((request as any)?.briefIds) ? (request as any).briefIds.length : 1;

  async function confirm() {
    setCreating(true); setErr(null);
    try {
      const r = await api("/api/runs", { method: "POST", json: { ...request, runCapUsd: cap, maxPipelines: maxP } });
      onCreated(r);
    } catch (e) { setErr((e as Error).message); } finally { setCreating(false); }
  }

  const t = plan?.plan?.totals;
  return (
    <Modal open={open} onClose={onClose} title="Run plan">
      <div className="space-y-4">
        {loading && <LoadingBlock rows={2} />}
        {err && <Notice tone="bad">{err}</Notice>}
        {t && (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3" data-testid="plan-totals">
              <Metric label="Pipelines" value={t.pipelines * nBriefs} />
              <Metric label="Unique API calls" value={t.uniqueCalls * nBriefs} hint="after caching" />
              <Metric label="Est. cost" value={usd(t.estCostUsd * nBriefs, 2)} />
              <Metric label="Est. time" value={secs(t.estSeconds * 1000 * nBriefs)} hint="serial upper bound" />
              <Metric label="Deduped nodes" value={t.nodesDeduped} hint="shared by pipelines" />
              <Metric label="Reused (cached)" value={t.nodesReused} hint="from earlier runs" />
            </div>
            {nBriefs > 1 && <Notice>One run is created per brief ({nBriefs}); totals above are for all of them.</Notice>}
            {plan.meta.real ? <Notice tone="warn">Real vendor APIs will be called and will cost real money. Video is the expensive part.</Notice> : <Notice>Mock mode: no real calls, simulated cost only.</Notice>}
            <div className="max-h-44 space-y-1 overflow-y-auto rounded-lg border border-line p-2 text-sm">
              {plan.plan.pipelines.map((p: any, i: number) => {
                const keys = Object.values(p.nodeKeys) as string[];
                const reused = keys.filter((k) => plan.plan.nodes.find((n: any) => n.key === k)?.reused).length;
                return (
                  <div key={i} className="flex items-center justify-between gap-2">
                    <span className="truncate text-slate-200">{p.label}</span>
                    {reused > 0 && <span className="chip shrink-0 border-violet-800 text-violet-300">{reused}/{keys.length} reused</span>}
                  </div>
                );
              })}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="cap">Hard budget cap for this run (USD)</label>
                <input id="cap" type="number" min={0.01} step={0.5} className="field" value={cap} onChange={(e) => setCap(Math.max(0.01, Number(e.target.value) || 0.01))} />
                <p className="mt-1 text-xs text-muted">The run aborts the moment spend would exceed this. Monthly: {usd(plan.meta.monthlySpentUsd, 2)} of {usd(plan.meta.monthlyBudgetUsd, 2)} real spend used.</p>
              </div>
              <div>
                <label className="label" htmlFor="maxp">Max pipelines</label>
                <input id="maxp" type="number" min={1} max={200} className="field" value={maxP} onChange={(e) => setMaxP(Math.max(1, Number(e.target.value) || 1))} />
              </div>
            </div>
            {plan.meta.willExceedCap && <Notice tone="bad">The estimated cost ({usd(t.estCostUsd, 2)}) is above the cap ({usd(cap, 2)}). The run would be aborted part-way. Raise the cap or reduce the plan.</Notice>}
          </>
        )}
        <div className="flex justify-end gap-2">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={confirm} disabled={!t || creating}>{creating ? "Starting…" : "Confirm and run"}</button>
        </div>
      </div>
    </Modal>
  );
}

function Metric({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <div className="rounded-lg border border-line bg-bg p-3">
      <div className="text-[11px] uppercase tracking-wide text-muted">{label}</div>
      <div className="text-lg font-semibold text-white">{value}</div>
      {hint && <div className="text-[11px] text-muted">{hint}</div>}
    </div>
  );
}
