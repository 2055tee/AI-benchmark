"use client";
import { useState } from "react";
import { Check, X } from "lucide-react";
import { api, useFetch, usd } from "@/lib/client";
import { ErrorBox, LoadingBlock, Notice, NAChip, PageHeader, VendorChip } from "@/components/ui";
import { STAGE_ORDER } from "@/config/capabilities";
import { STAGES } from "@/lib/pipeline/stages";
import type { Vendor } from "@/config/models";

export default function SettingsPage() {
  const { data, error, loading, reload, setData } = useFetch<any>("/api/settings");
  const [tests, setTests] = useState<Record<string, { ok: boolean; message: string; latencyMs: number } | "loading">>({});
  const [budget, setBudget] = useState<string | null>(null);
  const [saveErr, setSaveErr] = useState<string | null>(null);

  async function update(patch: Record<string, unknown>) {
    setSaveErr(null);
    try { setData(await api("/api/settings", { method: "PUT", json: patch })); } catch (e) { setSaveErr((e as Error).message); }
  }
  async function test(vendor: string) {
    setTests((t) => ({ ...t, [vendor]: "loading" }));
    try { const r = await api("/api/settings/test", { method: "POST", json: { vendor } }); setTests((t) => ({ ...t, [vendor]: r })); }
    catch (e) { setTests((t) => ({ ...t, [vendor]: { ok: false, message: (e as Error).message, latencyMs: 0 } })); }
  }

  return (
    <>
      <PageHeader title="Settings" subtitle="Keys live only in .env.local on the server. This page shows whether each key is present, never its value." />
      {error && <ErrorBox message={error} retry={reload} />}
      {loading && <LoadingBlock rows={4} />}
      {data && (
        <div className="space-y-6">
          {saveErr && <Notice tone="bad">{saveErr}</Notice>}
          <section className="card p-5">
            <h2 className="mb-3 text-sm font-semibold text-white">API keys</h2>
            <div className="divide-y divide-line">
              {data.keys.map((k: any) => {
                const t = tests[k.vendor];
                return (
                  <div key={k.vendor} className="flex flex-wrap items-center justify-between gap-3 py-3" data-testid={`key-${k.vendor}`}>
                    <div className="flex items-center gap-3"><VendorChip vendor={k.vendor as Vendor} /><code className="text-xs text-muted">{k.env}</code></div>
                    <div className="flex flex-wrap items-center gap-3">
                      <span data-testid={`key-status-${k.vendor}`} className={`chip ${k.present ? "border-emerald-800 text-emerald-300" : "border-line text-slate-400"}`}>{k.present ? <><Check size={12} /> present</> : <><X size={12} /> missing</>}</span>
                      <span className="text-xs text-muted">{k.mocked ? "running in mock mode" : "live calls"}</span>
                      <button className="btn btn-sm" onClick={() => test(k.vendor)} disabled={t === "loading"}>{t === "loading" ? "Testing…" : "Test connection"}</button>
                    </div>
                    {t && t !== "loading" && <div className={`w-full text-xs ${t.ok ? "text-emerald-300" : "text-red-300"}`} role="status">{t.ok ? "OK" : "Failed"}: {t.message}{t.latencyMs ? ` (${t.latencyMs}ms)` : ""}</div>}
                  </div>
                );
              })}
            </div>
            <p className="mt-3 text-xs text-muted">To add keys: paste them into <code>.env.local</code>, set <code>MOCK_MODE=false</code>, restart the server. A vendor with an empty key is always mocked.</p>
          </section>

          <section className="card grid grid-cols-1 gap-5 p-5 md:grid-cols-3">
            <div>
              <div className="label">Mock mode</div>
              <label className="flex cursor-pointer items-center gap-3">
                <input type="checkbox" role="switch" aria-label="Mock mode" className="h-5 w-9 accent-amber-400" checked={data.mockMode} onChange={(e) => update({ mockMode: e.target.checked })} />
                <span className="text-sm text-slate-200">{data.mockMode ? "On: fake output, no spend" : "Off: real calls where a key exists"}</span>
              </label>
            </div>
            <div>
              <label className="label" htmlFor="bud">Monthly budget cap (USD)</label>
              <div className="flex gap-2">
                <input id="bud" type="number" min={0.01} step={1} className="field" value={budget ?? data.monthlyBudgetUsd} onChange={(e) => setBudget(e.target.value)} />
                <button className="btn" disabled={budget === null} onClick={() => { update({ monthlyBudgetUsd: Number(budget) }); setBudget(null); }}>Save</button>
              </div>
              <p className="mt-1 text-xs text-muted">Real spend this month: {usd(data.spend.realUsd, 2)} · simulated {usd(data.spend.simulatedUsd, 2)}. Also set a vendor-side monthly limit.</p>
            </div>
            <div>
              <label className="label" htmlFor="conc">Concurrency per vendor</label>
              <select id="conc" className="field" value={data.concurrency} onChange={(e) => update({ concurrency: Number(e.target.value) })}>{[1, 2, 3, 4, 6, 8].map((n) => <option key={n}>{n}</option>)}</select>
              <p className="mt-1 text-xs text-muted">Parallel calls per vendor. Lower it if you hit rate limits.</p>
            </div>
          </section>

          <section className="card p-5">
            <h2 className="mb-1 text-sm font-semibold text-white">Model configuration (read-only)</h2>
            <p className="mb-3 text-xs text-muted">Defined in <code>src/config/models.ts</code>. Verify IDs and prices against each vendor&apos;s docs before spending real money.</p>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead className="text-left text-xs uppercase text-muted"><tr><th className="py-2 pr-4">Vendor</th><th className="py-2 pr-4">Text</th><th className="py-2 pr-4">Image</th><th className="py-2">Video</th></tr></thead>
                <tbody>
                  {data.models.map((m: any) => (
                    <tr key={m.vendor} className="border-t border-line align-top">
                      <td className="py-2.5 pr-4"><VendorChip vendor={m.vendor} /></td>
                      <td className="py-2.5 pr-4">{m.text ? <><code>{m.text.id}</code><div className="text-xs text-muted">${m.text.pricing.inPerMTok}/M in · ${m.text.pricing.outPerMTok}/M out</div></> : <NAChip />}</td>
                      <td className="py-2.5 pr-4">{m.image ? <><code>{m.image.id}</code><div className="text-xs text-muted">${m.image.pricing.perImage}/image</div></> : <NAChip />}</td>
                      <td className="py-2.5">{m.video ? <><code>{m.video.id}</code><div className="text-xs text-muted">${m.video.pricing.perSecond}/second</div></> : <NAChip />}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <h3 className="mb-2 mt-5 text-xs font-semibold uppercase text-muted">Capability matrix</h3>
            <div className="flex flex-wrap gap-2 text-xs">
              {STAGE_ORDER.map((s) => <span key={s} className="chip border-line text-slate-300">{STAGES[s].index} {STAGES[s].short}: {data.matrix[s].vendors.join(", ")}</span>)}
            </div>
          </section>

          <section className="card p-5 text-sm">
            <h2 className="mb-2 text-sm font-semibold text-white">Environment</h2>
            <p className="text-slate-300">ffmpeg: {data.ffmpeg ? <span className="text-emerald-300">found — final videos are stitched into one file</span> : <span className="text-amber-300">not found — clips play sequentially (install ffmpeg to stitch)</span>}</p>
          </section>
        </div>
      )}
    </>
  );
}
