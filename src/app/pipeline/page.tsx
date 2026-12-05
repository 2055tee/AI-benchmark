"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { api, useFetch } from "@/lib/client";
import { EmptyState, ErrorBox, LoadingBlock, NAChip, Notice, PageHeader, VendorChip } from "@/components/ui";
import { PlanDialog } from "@/components/plan-dialog";
import { CAPABILITY_MATRIX, SKIPPED_FOR_VIDEO_VENDOR, STAGE_ORDER, type StageId } from "@/config/capabilities";
import { VENDORS, VENDOR_LABEL, type Vendor } from "@/config/models";
import { STAGES } from "@/lib/pipeline/stages";
import { DIRECTION_FIELDS, hasDirection } from "@/lib/pipeline/direction";

type Spec = Partial<Record<StageId, Vendor>>;
type RunMode = "creative" | "directed" | "both";
const RUN_MODES: { id: RunMode; label: string; hint: string }[] = [
  { id: "creative", label: "Creative", hint: "The AI invents the hero, setting, story and look from the brief." },
  { id: "directed", label: "Directed", hint: "Each stage follows the brief's Creative direction and fills only the gaps." },
  { id: "both", label: "Both (compare)", hint: "Runs each pipeline creative and directed. Doubles the pipeline count and cost." },
];
const TEXT: StageId[] = ["script", "character", "scene", "actions", "lighting", "camera"];
const IMAGE: StageId[] = ["characterImage", "productImage", "locationImage", "shotSetting", "keyframes"];
const OPTIONAL: StageId[] = [...IMAGE, "video"];
/** Why a stage is dropped automatically for this pipeline's video vendor (null when it runs). */
const skippedBy = (spec: Partial<Record<StageId, Vendor>>, s: StageId) => (spec.video && SKIPPED_FOR_VIDEO_VENDOR[spec.video]?.stages.includes(s) ? SKIPPED_FOR_VIDEO_VENDOR[spec.video]!.reason : null);

const mk = (text: Vendor, media: Vendor): Spec => ({
  ...Object.fromEntries(TEXT.map((s) => [s, text])),
  ...Object.fromEntries(IMAGE.map((s) => [s, media])),
  video: "gemini", // only Gemini (Omni Flash) can make video
});
const PRESETS: { id: string; label: string; spec: Spec }[] = [
  { id: "all-openai", label: "OpenAI text+images, Gemini video", spec: mk("openai", "openai") },
  { id: "all-gemini", label: "All-Gemini", spec: mk("gemini", "gemini") },
  { id: "claude-openai", label: "Claude text + OpenAI images", spec: mk("anthropic", "openai") },
  { id: "claude-gemini", label: "Claude text + Gemini media", spec: mk("anthropic", "gemini") },
];

interface Group { id: string; label: string; stages: StageId[]; options: Vendor[] }
function groupsFor(grouped: boolean): Group[] {
  if (grouped)
    return [
      { id: "text", label: "Text stages 1–6 (script → camera)", stages: TEXT, options: CAPABILITY_MATRIX.script.vendors },
      { id: "image", label: "Image stages (character, product, locations, shot settings, keyframes)", stages: IMAGE, options: CAPABILITY_MATRIX.keyframes.vendors },
      { id: "video", label: "Video (8)", stages: ["video"], options: CAPABILITY_MATRIX.video.vendors },
    ];
  return STAGE_ORDER.map((s) => ({ id: s, label: `${STAGES[s].index}. ${STAGES[s].name}`, stages: [s], options: CAPABILITY_MATRIX[s].vendors }));
}

export default function PipelineBuilder() {
  const router = useRouter();
  const briefs = useFetch<any[]>("/api/briefs");
  const [briefId, setBriefId] = useState<string>("");
  const [spec, setSpec] = useState<Spec>(PRESETS[0].spec);
  const [mode, setMode] = useState<"single" | "matrix">("single");
  const [grouped, setGrouped] = useState(true);
  const [allowed, setAllowed] = useState<Record<string, Vendor[]>>({});
  const [maxP, setMaxP] = useState(12);
  const [open, setOpen] = useState(false);
  const [presetMsg, setPresetMsg] = useState<string | null>(null);
  const [runMode, setRunMode] = useState<RunMode>("creative");

  const bid = briefId || briefs.data?.[0]?.id || "";
  const brief = briefs.data?.find((b) => b.id === bid);
  const briefDirected = hasDirection(brief?.direction);
  const needsDirection = runMode !== "creative" && !briefDirected;
  const modeFactor = runMode === "both" ? 2 : 1;

  const groups = useMemo(() => groupsFor(grouped), [grouped]);
  const sel = (g: Group) => allowed[`${grouped}:${g.id}`] ?? g.options;
  const vendorCombos = groups.reduce((a, g) => a * Math.max(sel(g).length, 0), 1);
  const combos = vendorCombos * modeFactor;

  const matrixSpecs = useMemo<Spec[]>(() => {
    let out: Spec[] = [{}];
    for (const g of groups) {
      const next: Spec[] = [];
      for (const base of out) for (const v of sel(g)) { const s = { ...base }; for (const st of g.stages) s[st] = v; next.push(s); }
      out = next;
      if (out.length > maxP * 4) break;
    }
    return out;
  }, [groups, allowed, grouped, maxP]); // eslint-disable-line react-hooks/exhaustive-deps

  const request = useMemo(() => {
    if (!bid || needsDirection) return null;
    if (mode === "single") return { kind: "pipeline", briefId: bid, specs: [spec], mode: runMode };
    if (combos > maxP || combos === 0) return null;
    return { kind: "pipeline", briefId: bid, specs: matrixSpecs.slice(0, Math.floor(maxP / modeFactor)), mode: runMode };
  }, [bid, mode, spec, combos, maxP, matrixSpecs, runMode, needsDirection, modeFactor]);
  const pipelineCount = mode === "single" ? modeFactor : Math.min(combos, maxP);

  async function bestOfMix() {
    setPresetMsg(null);
    try {
      const r = await api("/api/presets");
      setSpec(r.bestOfMix);
      setPresetMsg("Best-of-mix filled from your leaderboard (highest Elo per stage). Stages with no votes fall back to the first eligible vendor.");
    } catch (e) { setPresetMsg((e as Error).message); }
  }

  return (
    <>
      <PageHeader title="Pipeline Builder" subtitle="Mode B. Choose one vendor per stage and compare whole pipelines end to end. Identical (stage, vendor, model, prompt version, upstream) nodes run once and are reused." />
      {briefs.error && <ErrorBox message={briefs.error} retry={briefs.reload} />}
      {briefs.loading && <LoadingBlock />}
      {briefs.data && briefs.data.length === 0 && <EmptyState title="No briefs" body="Create a brief first." />}
      {briefs.data && briefs.data.length > 0 && (
        <div className="space-y-5">
          <section className="card flex flex-wrap items-end gap-4 p-5">
            <div className="min-w-[220px] flex-1"><label className="label" htmlFor="brief">Brief</label>
              <select id="brief" className="field" value={bid} onChange={(e) => setBriefId(e.target.value)}>{briefs.data.map((b) => <option key={b.id} value={b.id}>{b.name} — {b.product}</option>)}</select></div>
            <div role="tablist" aria-label="Mode" className="flex rounded-lg border border-line p-0.5">
              {(["single", "matrix"] as const).map((m) => (
                <button key={m} role="tab" aria-selected={mode === m} onClick={() => setMode(m)} className={`rounded-md px-4 py-1.5 text-sm ${mode === m ? "bg-accent text-black" : "text-slate-300"}`}>{m === "single" ? "Single pipeline" : "Full matrix"}</button>
              ))}
            </div>
          </section>

          <section className="card p-5">
            <h2 className="mb-1 text-sm font-semibold text-white">What to test</h2>
            <p className="mb-3 text-xs text-muted">Creative tests how good the AI&apos;s own ideas are. Directed tests how well it follows your Creative direction from the brief. Both runs each pipeline twice so you can compare the results side by side.</p>
            <div role="radiogroup" aria-label="Run mode" className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {RUN_MODES.map((m) => (
                <label key={m.id} className={`flex cursor-pointer flex-col rounded-lg border px-3 py-2 ${runMode === m.id ? "border-accent bg-accent/10" : "border-line"}`}>
                  <span className="flex items-center gap-2 text-sm text-white"><input type="radio" name="run-mode" className="accent-amber-400" checked={runMode === m.id} onChange={() => setRunMode(m.id)} />{m.label}</span>
                  <span className="mt-0.5 text-xs text-muted">{m.hint}</span>
                </label>
              ))}
            </div>
            {needsDirection && (
              <div className="mt-3"><Notice tone="warn">The brief &quot;{brief?.name}&quot; has no Creative direction yet. Open it on the <Link href="/briefs" className="underline">Briefs page</Link>, fill in at least one Creative direction field (hero, setting, story, storyboard, lighting or camera), then come back.</Notice></div>
            )}
            {!needsDirection && runMode !== "creative" && <p className="mt-2 text-xs text-muted">Direction used: {DIRECTION_FIELDS.filter((f) => brief?.direction?.[f.key]?.trim()).map((f) => f.label).join(", ")}.</p>}
          </section>

          {mode === "single" ? (
            <>
              <section className="card p-5">
                <h2 className="mb-3 text-sm font-semibold text-white">Presets</h2>
                <div className="flex flex-wrap gap-2">
                  {PRESETS.map((p) => <button key={p.id} className="btn btn-sm" onClick={() => { setSpec(p.spec); setPresetMsg(null); }}>{p.label}</button>)}
                  <button className="btn btn-sm" onClick={bestOfMix}>Best-of-mix (from my leaderboard)</button>
                </div>
                {presetMsg && <p className="mt-2 text-xs text-muted">{presetMsg}</p>}
              </section>

              <section className="card p-5">
                <h2 className="mb-4 text-sm font-semibold text-white">Stages</h2>
                <ol className="space-y-2.5" aria-label="Pipeline stages">
                  {STAGE_ORDER.map((s) => (
                    <li key={s} className="grid grid-cols-1 items-center gap-2 rounded-lg border border-line px-3 py-2.5 sm:grid-cols-[1fr_auto_auto]">
                      <div className="flex items-center gap-3">
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-panel2 text-xs font-semibold text-accent">{STAGES[s].index}</span>
                        <div><div className="text-sm font-medium text-white">{STAGES[s].name}</div><div className="text-[11px] uppercase text-muted">{CAPABILITY_MATRIX[s].modality}</div></div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {VENDORS.filter((v) => !CAPABILITY_MATRIX[s].vendors.includes(v)).map((v) => <span key={v} className="inline-flex items-center gap-1"><span className="text-[11px] text-slate-500">{VENDOR_LABEL[v]}</span><NAChip /></span>)}
                      </div>
                      {skippedBy(spec, s) ? (
                        <span className="chip border-amber-800 text-amber-300 sm:w-44" title={skippedBy(spec, s)!} data-testid={`auto-skip-${s}`}>skipped for {VENDOR_LABEL[spec.video!]}</span>
                      ) : (
                      <select aria-label={`Vendor for ${STAGES[s].name}`} className="field sm:w-44" value={spec[s] ?? ""}
                        onChange={(e) => setSpec((cur) => { const n = { ...cur }; if (e.target.value) n[s] = e.target.value as Vendor; else delete n[s]; return n; })}>
                        {OPTIONAL.includes(s) && <option value="">— skip this stage —</option>}
                        {CAPABILITY_MATRIX[s].vendors.map((v) => <option key={v} value={v}>{VENDOR_LABEL[v]}</option>)}
                      </select>
                      )}
                    </li>
                  ))}
                </ol>
                <div className="mt-4 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                  Pipeline:
                  {STAGE_ORDER.map((s) => spec[s] && !skippedBy(spec, s) && <span key={s} className="inline-flex items-center gap-1"><span>{STAGES[s].index}</span><VendorChip vendor={spec[s]!} small /></span>)}
                </div>
              </section>
            </>
          ) : (
            <section className="card space-y-4 p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-white">Full matrix: every combination of the eligible vendors you tick</h2>
                  <p className="mt-1 text-[11px] text-amber-300">Pipelines with {VENDOR_LABEL.bytedance} video skip character sheets automatically (it refuses images of realistic people).</p>
                </div>
                <label className="flex items-center gap-2 text-sm text-slate-300"><input type="checkbox" className="accent-amber-400" checked={grouped} onChange={(e) => setGrouped(e.target.checked)} /> Group stages (same vendor for all text stages, all image stages)</label>
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {groups.map((g) => (
                  <div key={g.id} className="rounded-lg border border-line p-3">
                    <div className="mb-2 text-sm text-white">{g.label}</div>
                    <div className="flex flex-wrap gap-2">
                      {VENDORS.map((v) => g.options.includes(v) ? (
                        <label key={v} className="flex cursor-pointer items-center gap-1.5 rounded-md border border-line px-2 py-1">
                          <input type="checkbox" className="accent-amber-400" checked={sel(g).includes(v)} onChange={(e) => setAllowed((cur) => { const c = cur[`${grouped}:${g.id}`] ?? g.options; return { ...cur, [`${grouped}:${g.id}`]: e.target.checked ? [...c, v] : c.filter((x) => x !== v) }; })} />
                          <VendorChip vendor={v} small />
                        </label>
                      ) : <NAChip key={v} title={`${VENDOR_LABEL[v]} is N/A for this group`} />)}
                    </div>
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap items-end gap-4">
                <div><label className="label" htmlFor="maxp">Max pipelines</label><input id="maxp" type="number" min={1} max={200} className="field w-28" value={maxP} onChange={(e) => setMaxP(Math.max(1, Number(e.target.value) || 1))} /></div>
                <div className="pb-2 text-sm text-slate-300" data-testid="combo-count">{combos.toLocaleString()} combination{combos !== 1 && "s"}{modeFactor > 1 && ` (${vendorCombos.toLocaleString()} × creative and directed)`}</div>
              </div>
              {combos > maxP && <Notice tone="warn">{combos.toLocaleString()} combinations exceeds the max-pipelines cap of {maxP}. Untick vendors, group stages, or raise the cap.</Notice>}
            </section>
          )}

          <div className="flex justify-end">
            <button className="btn btn-primary" disabled={!request} onClick={() => setOpen(true)}>{pipelineCount === 1 ? "Review plan" : `Review plan for ${pipelineCount} pipelines`}</button>
          </div>
        </div>
      )}
      <PlanDialog open={open} onClose={() => setOpen(false)} request={request} onCreated={(r) => router.push(`/runs/${r.runId}`)} />
    </>
  );
}
