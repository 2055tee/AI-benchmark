"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Clapperboard } from "lucide-react";
import { api, useFetch, usd, when } from "@/lib/client";
import { MODELS, VENDORS, VENDOR_LABEL, type Vendor } from "@/config/models";
import { STEP_LABELS } from "@/components/director-parts";
import { EmptyState, ErrorBox, LoadingBlock, Notice, PageHeader, StatusBadge, VendorChip } from "@/components/ui";

const ROLES = [
  { key: "script", label: "Script, checks and shot breakdown", modality: "text" },
  { key: "image", label: "References and keyframes", modality: "image" },
  { key: "video", label: "Video clips", modality: "video" },
] as const;

type Vendors = { script: Vendor; image: Vendor; video: Vendor };

export default function DirectorPage() {
  const router = useRouter();
  const briefs = useFetch<any[]>("/api/briefs");
  const runs = useFetch<any[]>("/api/director/runs");
  const [briefId, setBriefId] = useState("");
  const [vendors, setVendors] = useState<Vendors>({ script: "anthropic", image: "openai", video: "bytedance" });
  const [style, setStyle] = useState<"realistic" | "creative">("realistic");
  const [cap, setCap] = useState(5);
  const [plan, setPlan] = useState<any>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!briefId && briefs.data?.length) setBriefId(briefs.data[0].id);
  }, [briefs.data, briefId]);

  useEffect(() => {
    if (!briefId) return;
    let live = true;
    api("/api/director/plan", { method: "POST", json: { briefId, vendors, style, runCapUsd: cap } })
      .then((p) => live && (setPlan(p), setPlanError(null)))
      .catch((e) => live && (setPlan(null), setPlanError(e.message)));
    return () => {
      live = false;
    };
  }, [briefId, vendors, style, cap]);

  const start = async () => {
    setBusy(true);
    try {
      const r = await api<{ runId: string }>("/api/director/runs", { method: "POST", json: { briefId, vendors, style, runCapUsd: cap } });
      router.push(`/director/${r.runId}`);
    } catch (e) {
      setPlanError((e as Error).message);
      setBusy(false);
    }
  };

  const anyReal = plan && Object.values(plan.mocked as Record<string, boolean>).some((m) => !m);
  const overCap = plan && plan.estimate.totalUsd > cap;
  const overMonth = plan && anyReal && plan.estimate.totalUsd > plan.monthly.leftUsd;

  return (
    <>
      <PageHeader
        title="Director pipeline"
        subtitle="One brief, planned like a film shoot: a detailed director's script, checked references and keyframes, one clip per shot, stitched with planned cuts, then your review."
      />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="card p-5">
          <h2 className="mb-4 font-semibold text-white">New run</h2>
          {briefs.error && <ErrorBox message={briefs.error} retry={briefs.reload} />}
          <label className="label" htmlFor="brief">Brief</label>
          <select id="brief" className="field mb-1" value={briefId} onChange={(e) => setBriefId(e.target.value)}>
            {briefs.data?.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} · {b.durationSec}s · {b.aspectRatio}
              </option>
            ))}
          </select>
          <p className="mb-4 text-xs text-muted">
            Photos uploaded on the brief (product, characters, locations) are used as hard references and never regenerated. <Link className="text-accent" href="/briefs">Edit briefs</Link>
          </p>

          <div className="grid gap-4 md:grid-cols-3">
            {ROLES.map((r) => (
              <div key={r.key}>
                <label className="label" htmlFor={`v-${r.key}`}>{r.label}</label>
                <select id={`v-${r.key}`} className="field" value={vendors[r.key]} onChange={(e) => setVendors({ ...vendors, [r.key]: e.target.value as Vendor })}>
                  {VENDORS.filter((v) => MODELS[v][r.modality]).map((v) => (
                    <option key={v} value={v}>
                      {VENDOR_LABEL[v]} · {MODELS[v][r.modality]!.label}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>

          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <div>
              <span className="label">Look</span>
              <div className="flex gap-2">
                {(["realistic", "creative"] as const).map((s) => (
                  <button key={s} type="button" className={`btn btn-sm ${style === s ? "!border-accent !text-accent" : ""}`} onClick={() => setStyle(s)} aria-pressed={style === s}>
                    {s === "realistic" ? "Realistic (default)" : "Creative / stylised"}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="label" htmlFor="cap">Run cap (USD)</label>
              <input id="cap" type="number" min={0.5} step={0.5} className="field" value={cap} onChange={(e) => setCap(Number(e.target.value) || 0)} />
            </div>
          </div>

          <div className="mt-5 rounded-lg border border-line bg-bg/60 p-4 text-sm">
            <div className="mb-2 font-medium text-white">The 9 steps</div>
            <div className="flex flex-wrap gap-1.5">
              {STEP_LABELS.map((s) => (
                <span key={s} className="chip border-line text-slate-300">{s}</span>
              ))}
            </div>
            <p className="mt-2 text-xs text-muted">
              Checks: the script model checks every generated image against a yes/no checklist. On a fail it writes what is wrong, the image is made once more with that fix, and if both fail it picks the better one and flags it for you.
            </p>
          </div>

          {planError && <div className="mt-4"><Notice tone="bad">{planError}</Notice></div>}
          {plan && (
            <div className="mt-4">
              <table className="w-full text-sm">
                <tbody>
                  {plan.estimate.lines.map((l: any) => (
                    <tr key={l.label} className="border-t border-line">
                      <td className="py-1.5 text-slate-300">{l.label}</td>
                      <td className="py-1.5 text-right text-muted">×{l.count}</td>
                      <td className="py-1.5 text-right">{usd(l.usd)}</td>
                    </tr>
                  ))}
                  <tr className="border-t border-line font-semibold">
                    <td className="py-1.5 text-white">Estimate {anyReal ? "(real money)" : "(mock: $0 real)"}</td>
                    <td />
                    <td className="py-1.5 text-right text-white">{usd(plan.estimate.totalUsd, 2)}</td>
                  </tr>
                </tbody>
              </table>
              <div className="mt-2 flex flex-wrap gap-2 text-xs">
                {ROLES.map((r) => (
                  <span key={r.key} className={`chip ${plan.mocked[r.key] ? "border-line text-muted" : "border-amber-700 text-amber-300"}`}>
                    {r.key}: {plan.mocked[r.key] ? "mock" : "REAL"}
                  </span>
                ))}
                {anyReal && <span className="chip border-line text-muted">month: {usd(plan.monthly.spentUsd, 2)} of {usd(plan.monthly.budgetUsd, 2)} spent</span>}
              </div>
              {overCap && <div className="mt-3"><Notice tone="warn">The estimate is above the run cap: the run will stop when it reaches {usd(cap, 2)}.</Notice></div>}
              {overMonth && <div className="mt-3"><Notice tone="warn">The estimate is above what is left of this month&apos;s budget ({usd(plan.monthly.leftUsd, 2)}).</Notice></div>}
            </div>
          )}

          <div className="mt-5 flex justify-end">
            <button className="btn btn-primary" disabled={!briefId || !plan || busy} onClick={start} data-testid="start-director">
              <Clapperboard size={16} />
              {busy ? "Starting…" : anyReal ? `Start real run (~${usd(plan?.estimate.totalUsd ?? 0, 2)})` : "Start mock run"}
            </button>
          </div>
        </div>

        <div className="card p-5">
          <h2 className="mb-3 font-semibold text-white">Runs</h2>
          {runs.error && <ErrorBox message={runs.error} retry={runs.reload} />}
          {runs.loading && <LoadingBlock rows={2} />}
          {runs.data?.length === 0 && <EmptyState title="No Director runs yet" />}
          <ul className="flex flex-col gap-2">
            {runs.data?.map((r) => (
              <li key={r.id}>
                <Link href={`/director/${r.id}`} className="block rounded-lg border border-line p-3 hover:border-slate-500" data-testid="director-run">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-medium text-white">{r.name}</span>
                    <StatusBadge status={r.status} />
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                    <VendorChip vendor={r.config.vendors.script} small />
                    <VendorChip vendor={r.config.vendors.image} small />
                    <VendorChip vendor={r.config.vendors.video} small />
                    <span>{usd(r.spendUsd)}</span>
                    <span>· {when(r.createdAt)}</span>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </>
  );
}
