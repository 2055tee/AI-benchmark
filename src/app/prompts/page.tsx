"use client";
import { useEffect, useMemo, useState } from "react";
import { Lock, RotateCcw } from "lucide-react";
import { api, useFetch, when } from "@/lib/client";
import { ErrorBox, LoadingBlock, NAChip, Notice, PageHeader, VendorChip } from "@/components/ui";
import { VENDORS, type Vendor } from "@/config/models";
import { templatePlaceholders } from "@/lib/pipeline/placeholders";

const PLACEHOLDER_HELP: Record<string, string> = {
  product: "brief", audience: "brief", tone: "brief / style", durationSec: "brief / style", aspectRatio: "brief / style", brandNotes: "brief",
  visualStyle: "style", extraInstructions: "style", script: "stage 1 output", character: "stage 2 output", scene: "stage 3 output",
  actions: "stage 4 output", lighting: "stage 5 output", camera: "stage 6 output", characterId: "stage 2 (per cast member)", characterRole: "stage 2 (per cast member)", characterName: "stage 2 (per cast member)", characterAppearance: "stage 2 (per cast member)",
  characterWardrobe: "stage 2 (per cast member)", characterTokens: "stage 2 (per cast member; per shot: everyone in the shot)", shotId: "per shot", shotDescription: "per shot", shotDurationSec: "per shot",
  actionText: "per shot", sceneText: "stage 3", lightingText: "per shot", cameraText: "per shot",
  locationId: "stage 3 (per location / per shot)", locationName: "stage 3 (per location / per shot)", locationDescription: "stage 3 (per location / per shot)",
  timeOfDay: "stage 3", palette: "stage 3", props: "stage 3",
  direction: "brief's Creative direction (Directed runs only; added at the end if omitted)",
};

export default function PromptEditor() {
  const { data, error, loading, reload } = useFetch<any>("/api/prompts");
  const [sel, setSel] = useState<string>("script");
  const [draft, setDraft] = useState("");
  const [style, setStyle] = useState<any>(null);
  const [msg, setMsg] = useState<{ tone: "info" | "bad"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const stage = data?.stages.find((s: any) => s.id === sel);
  useEffect(() => { if (stage) setDraft(stage.template); }, [stage?.id, stage?.version]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (data) setStyle(data.style); }, [data?.styleVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = stage && draft !== stage.template;
  const used = useMemo(() => templatePlaceholders(draft), [draft]);
  const locked = !!data?.locked;

  async function save() {
    setBusy(true); setMsg(null);
    try {
      const r = await api(`/api/prompts/${sel}`, { method: "PUT", json: { content: draft } });
      setMsg({ tone: "info", text: r.changed ? `Saved as version ${r.version}. Results made with the previous version are now marked stale. Re-run to regenerate them for all eligible vendors together.` : "No changes to save." });
      reload();
    } catch (e) { setMsg({ tone: "bad", text: (e as Error).message }); } finally { setBusy(false); }
  }
  async function reset() {
    setBusy(true); setMsg(null);
    try { await api(`/api/prompts/${sel}/reset`, { method: "POST" }); setMsg({ tone: "info", text: "Reset to the default template (new version)." }); reload(); }
    catch (e) { setMsg({ tone: "bad", text: (e as Error).message }); } finally { setBusy(false); }
  }
  async function saveStyle() {
    setBusy(true); setMsg(null);
    try {
      const r = await api(`/api/prompts/_global`, { method: "PUT", json: style });
      setMsg({ tone: "info", text: r.changed ? `Global style saved as version ${r.version}. All stage results are now stale.` : "No changes to save." });
      reload();
    } catch (e) { setMsg({ tone: "bad", text: (e as Error).message }); } finally { setBusy(false); }
  }

  return (
    <>
      <PageHeader title="Prompt Editor" subtitle="Each stage has exactly one template, shared by every vendor. Every edit applies to ALL vendors equally; there is no vendor-specific prompt text anywhere." />
      {error && <ErrorBox message={error} retry={reload} />}
      {loading && <LoadingBlock rows={4} />}
      {data && (
        <div className="space-y-4">
          {locked && <Notice tone="warn"><Lock size={13} className="mr-1 inline" /> A run is in progress, so prompt edits are blocked until it finishes or is cancelled.</Notice>}
          {msg && <Notice tone={msg.tone === "bad" ? "bad" : "info"}>{msg.text}</Notice>}

          <section className="card p-5">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-white">Global style settings <span className="ml-1 text-xs font-normal text-muted">v{data.styleVersion}</span></h2>
              <button className="btn btn-sm btn-primary" disabled={locked || busy || !style || JSON.stringify(style) === JSON.stringify(data.style)} onClick={saveStyle}>Save style</button>
            </div>
            {style && (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                <div><label className="label" htmlFor="s-tone">Tone (default)</label><input id="s-tone" className="field" disabled={locked} value={style.tone} onChange={(e) => setStyle({ ...style, tone: e.target.value })} /></div>
                <div><label className="label" htmlFor="s-vs">Visual style</label><input id="s-vs" className="field" disabled={locked} value={style.visualStyle} onChange={(e) => setStyle({ ...style, visualStyle: e.target.value })} /></div>
                <div className="grid grid-cols-2 gap-3">
                  <div><label className="label" htmlFor="s-ar">Aspect ratio</label><select id="s-ar" className="field" disabled={locked} value={style.aspectRatio} onChange={(e) => setStyle({ ...style, aspectRatio: e.target.value })}><option>16:9</option><option>9:16</option><option>1:1</option></select></div>
                  <div><label className="label" htmlFor="s-d">Duration (s)</label><input id="s-d" type="number" className="field" disabled={locked} value={style.durationSec} onChange={(e) => setStyle({ ...style, durationSec: Number(e.target.value) })} /></div>
                </div>
                <div className="md:col-span-2 xl:col-span-3"><label className="label" htmlFor="s-x">Extra instructions</label><textarea id="s-x" rows={2} className="field" disabled={locked} value={style.extraInstructions} onChange={(e) => setStyle({ ...style, extraInstructions: e.target.value })} /></div>
              </div>
            )}
            <p className="mt-2 text-xs text-muted">A brief&apos;s own tone, duration and aspect ratio win over these defaults. The brief itself is edited on the Briefs page.</p>
          </section>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[260px_1fr]">
            <nav className="card max-h-[70vh] overflow-y-auto p-2" aria-label="Stages">
              {data.stages.map((s: any) => (
                <button key={s.id} onClick={() => { setSel(s.id); setMsg(null); }} aria-current={sel === s.id}
                  className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm transition ${sel === s.id ? "bg-accent/15 text-accent" : "text-slate-300 hover:bg-panel2"}`}>
                  <span><span className="mr-2 text-xs text-muted">{s.index}</span>{s.name}</span>
                  <span className="text-[11px] text-muted">v{s.version}{!s.isDefault && " ✎"}</span>
                </button>
              ))}
            </nav>

            {stage && (
              <section className="card space-y-4 p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-semibold text-white">{stage.index}. {stage.name}</h2>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                      Runs on:
                      {VENDORS.map((v) => stage.vendors.includes(v) ? <VendorChip key={v} vendor={v as Vendor} small /> : <NAChip key={v} />)}
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button className="btn btn-sm" onClick={reset} disabled={locked || busy || stage.isDefault}><RotateCcw size={13} /> Reset to default</button>
                    <button className="btn btn-sm btn-primary" onClick={save} disabled={locked || busy || !dirty}>Save as v{stage.version + 1}</button>
                  </div>
                </div>
                <div>
                  <label className="label" htmlFor="tpl">Template (version {stage.version})</label>
                  <textarea id="tpl" className="field min-h-[320px] font-mono text-[13px] leading-relaxed" disabled={locked} value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} />
                </div>
                <div>
                  <div className="label">Placeholders used</div>
                  <div className="flex flex-wrap gap-1.5">
                    {used.length === 0 && <span className="text-xs text-muted">none</span>}
                    {[...new Set(used)].map((p) => <span key={p} className="chip border-line bg-panel2 font-mono text-slate-300" title={PLACEHOLDER_HELP[p] ?? "unknown placeholder, will be left as-is"}>{`{{${p}}}`}<span className="text-muted">· {PLACEHOLDER_HELP[p] ?? "unknown"}</span></span>)}
                  </div>
                </div>
                <details className="text-sm text-muted">
                  <summary className="cursor-pointer text-slate-300">Shared system prompt (read-only, identical for every vendor and stage)</summary>
                  <pre className="mt-2 whitespace-pre-wrap rounded-lg bg-bg p-3 text-xs">{data.systemPrompt}</pre>
                </details>
                <div>
                  <div className="label">Version history</div>
                  <div className="flex flex-wrap gap-2 text-xs text-muted">{stage.history.map((h: any) => <span key={h.version} className="chip border-line">v{h.version} · {when(h.createdAt)}</span>)}</div>
                </div>
              </section>
            )}
          </div>
        </div>
      )}
    </>
  );
}
