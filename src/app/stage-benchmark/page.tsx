"use client";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { useFetch } from "@/lib/client";
import { EmptyState, ErrorBox, LoadingBlock, NAChip, Notice, PageHeader, VendorChip } from "@/components/ui";
import { PlanDialog } from "@/components/plan-dialog";
import { CAPABILITY_MATRIX, STAGE_ORDER, type StageId } from "@/config/capabilities";
import { VENDORS, type Vendor } from "@/config/models";
import { STAGES } from "@/lib/pipeline/stages";

export default function StageBenchmark() {
  const router = useRouter();
  const briefs = useFetch<any[]>("/api/briefs");
  const [stage, setStage] = useState<StageId>("script");
  const [vendors, setVendors] = useState<Vendor[]>(CAPABILITY_MATRIX.script.vendors);
  const [picked, setPicked] = useState<string[]>([]);
  const [open, setOpen] = useState(false);

  const eligible = CAPABILITY_MATRIX[stage].vendors;
  const chosenBriefs = picked.length ? picked : briefs.data?.[0] ? [briefs.data[0].id] : [];

  function pickStage(s: StageId) {
    setStage(s);
    setVendors(CAPABILITY_MATRIX[s].vendors);
  }
  const request = useMemo(
    () => (chosenBriefs.length && vendors.length ? { kind: "stage", stage, vendors, briefId: chosenBriefs[0], briefIds: chosenBriefs } : null),
    [stage, vendors, chosenBriefs.join(",")], // eslint-disable-line react-hooks/exhaustive-deps
  );

  return (
    <>
      <PageHeader
        title="Stage Benchmark"
        subtitle="Mode A. Pick one stage and every eligible vendor runs on the identical canonical input (a frozen golden upstream), so only that stage differs."
      />
      {briefs.error && <ErrorBox message={briefs.error} retry={briefs.reload} />}
      {briefs.loading && <LoadingBlock />}
      {briefs.data && briefs.data.length === 0 && <EmptyState title="No briefs" body="Create a brief first." />}
      {briefs.data && briefs.data.length > 0 && (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1fr_340px]">
          <div className="space-y-5">
            <section className="card p-5">
              <h2 className="mb-3 text-sm font-semibold text-white">1. Stage</h2>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3" role="radiogroup" aria-label="Stage">
                {STAGE_ORDER.map((s) => (
                  <button key={s} role="radio" aria-checked={stage === s} onClick={() => pickStage(s)}
                    className={`rounded-lg border px-3 py-2.5 text-left text-sm transition ${stage === s ? "border-accent bg-accent/10 text-white" : "border-line text-slate-300 hover:border-slate-500"}`}>
                    <span className="mr-2 text-xs text-muted">{STAGES[s].index}</span>{STAGES[s].name}
                    <span className="mt-0.5 block text-[11px] uppercase text-muted">{CAPABILITY_MATRIX[s].modality}</span>
                  </button>
                ))}
              </div>
            </section>

            <section className="card p-5">
              <h2 className="mb-3 text-sm font-semibold text-white">2. Vendors</h2>
              <div className="flex flex-wrap gap-3">
                {VENDORS.map((v) =>
                  eligible.includes(v) ? (
                    <label key={v} className="flex cursor-pointer items-center gap-2 rounded-lg border border-line px-3 py-2">
                      <input type="checkbox" className="accent-amber-400" checked={vendors.includes(v)} onChange={(e) => setVendors((cur) => (e.target.checked ? [...cur, v] : cur.filter((x) => x !== v)))} />
                      <VendorChip vendor={v} />
                    </label>
                  ) : (
                    <div key={v} className="flex items-center gap-2 rounded-lg border border-dashed border-line px-3 py-2 opacity-80">
                      <VendorChip vendor={v} /><NAChip />
                    </div>
                  ),
                )}
              </div>
              <p className="mt-3 text-xs text-muted">N/A vendors are never scheduled for this stage. The capability matrix is data-driven (<code>src/config/capabilities.ts</code>).</p>
            </section>

            <section className="card p-5">
              <h2 className="mb-3 text-sm font-semibold text-white">3. Briefs</h2>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {briefs.data.map((b, i) => {
                  const checked = picked.length ? picked.includes(b.id) : i === 0;
                  return (
                    <label key={b.id} className="flex cursor-pointer items-start gap-2 rounded-lg border border-line px-3 py-2 text-sm">
                      <input type="checkbox" className="mt-1 accent-amber-400" checked={checked}
                        onChange={(e) => setPicked((cur) => { const base = cur.length ? cur : [briefs.data![0].id]; return e.target.checked ? [...new Set([...base, b.id])] : base.filter((x) => x !== b.id); })} />
                      <span><span className="font-medium text-white">{b.name}</span><span className="block text-xs text-muted">{b.product}</span></span>
                    </label>
                  );
                })}
              </div>
            </section>
          </div>

          <aside className="card h-fit space-y-3 p-5 xl:sticky xl:top-6">
            <h2 className="text-sm font-semibold text-white">Summary</h2>
            <p className="text-sm text-slate-300"><b>{STAGES[stage].name}</b> × {vendors.length} vendor{vendors.length !== 1 && "s"} × {chosenBriefs.length} brief{chosenBriefs.length !== 1 && "s"}</p>
            {STAGES[stage].deps.length > 0 && <Notice>Upstream input is the frozen golden output for each brief, identical for all vendors.</Notice>}
            <button className="btn btn-primary w-full" disabled={!request} onClick={() => setOpen(true)}>Review plan</button>
            {!vendors.length && <p className="text-xs text-amber-300">Pick at least one vendor.</p>}
          </aside>
        </div>
      )}
      <PlanDialog open={open} onClose={() => setOpen(false)} request={request}
        onCreated={(r) => router.push(r.runIds.length > 1 ? "/runs" : `/runs/${r.runId}`)} />
    </>
  );
}
