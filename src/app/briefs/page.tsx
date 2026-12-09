"use client";
import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { api, useFetch } from "@/lib/client";
import { EmptyState, ErrorBox, LoadingBlock, Modal, PageHeader } from "@/components/ui";
import { DIRECTION_FIELDS, DIRECTION_MAX_CHARS, EMPTY_DIRECTION } from "@/lib/pipeline/direction";
import type { BriefAssets, CreativeDirection, EndCardSettings } from "@/lib/pipeline/types";
import { AssetUploads, assetsSummary, EndCardEditor, endCardSummary } from "@/components/asset-uploads";
import { DEFAULT_END_CARD } from "@/lib/pipeline/assets";

interface Brief {
  id: string;
  name: string;
  product: string;
  audience: string;
  tone: string;
  durationSec: number;
  aspectRatio: string;
  brandNotes: string;
  direction?: CreativeDirection;
  assets?: BriefAssets;
  endCard?: EndCardSettings;
}
const BLANK = { name: "", product: "", audience: "", tone: "", durationSec: 12, aspectRatio: "16:9", brandNotes: "", direction: { ...EMPTY_DIRECTION }, assets: {} as BriefAssets, endCard: { ...DEFAULT_END_CARD } as EndCardSettings };
const filledFields = (d?: CreativeDirection) => DIRECTION_FIELDS.filter((f) => d?.[f.key]?.trim());

export default function BriefsPage() {
  const { data, error, loading, reload } = useFetch<Brief[]>("/api/briefs");
  const [editing, setEditing] = useState<(typeof BLANK & { id?: string }) | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  async function save() {
    if (!editing) return;
    setSaving(true);
    setFormError(null);
    try {
      const { id, ...body } = editing;
      if (id) await api(`/api/briefs/${id}`, { method: "PUT", json: body });
      else await api("/api/briefs", { method: "POST", json: body });
      setEditing(null);
      reload();
    } catch (e) {
      setFormError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  async function remove(b: Brief) {
    if (!confirm(`Delete brief "${b.name}"? Existing runs keep their own snapshot.`)) return;
    await api(`/api/briefs/${b.id}`, { method: "DELETE" });
    reload();
  }
  const set = (k: string, v: string | number) => setEditing((e) => (e ? { ...e, [k]: v } : e));
  const setDir = (k: keyof CreativeDirection, v: string) => setEditing((e) => (e ? { ...e, direction: { ...e.direction, [k]: v } } : e));
  const edit = (b?: Brief) => { setFormError(null); setEditing(b ? { ...b, direction: { ...EMPTY_DIRECTION, ...b.direction }, assets: b.assets ?? {}, endCard: { ...DEFAULT_END_CARD, ...b.endCard } } : { ...BLANK, direction: { ...EMPTY_DIRECTION }, assets: {}, endCard: { ...DEFAULT_END_CARD } }); };

  return (
    <>
      <PageHeader
        title="Briefs"
        subtitle="Stage 0: the brief every pipeline starts from. Briefs are snapshotted into each run, so editing one never changes past results."
        actions={<button className="btn btn-primary" onClick={() => edit()}><Plus size={14} /> New brief</button>}
      />
      {error && <ErrorBox message={error} retry={reload} />}
      {loading && <LoadingBlock />}
      {!loading && !error && data && data.length === 0 && <EmptyState title="No briefs" body="Create a brief to start benchmarking." action={<button className="btn btn-primary" onClick={() => edit()}>New brief</button>} />}
      {data && data.length > 0 && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 2xl:grid-cols-3">
          {data.map((b) => (
            <article key={b.id} className="card flex flex-col gap-3 p-5" data-testid="brief-card">
              <div className="flex items-start justify-between gap-2">
                <h2 className="text-base font-semibold text-white">{b.name}</h2>
                <div className="flex gap-1.5">
                  <button className="btn btn-sm" aria-label={`Edit ${b.name}`} onClick={() => edit(b)}><Pencil size={13} /></button>
                  <button className="btn btn-sm btn-danger" aria-label={`Delete ${b.name}`} onClick={() => remove(b)}><Trash2 size={13} /></button>
                </div>
              </div>
              <dl className="space-y-1.5 text-sm">
                <Row k="Product" v={b.product} />
                <Row k="Audience" v={b.audience} />
                <Row k="Tone" v={b.tone || "—"} />
                <Row k="Format" v={`${b.durationSec}s · ${b.aspectRatio}`} />
                <Row k="Brand notes" v={b.brandNotes || "—"} />
                <Row k="Direction" v={filledFields(b.direction).map((f) => f.label).join(", ") || "none (creative only)"} />
                <Row k="Your images" v={assetsSummary(b.assets) || "none (all generated)"} />
                <Row k="End card" v={endCardSummary(b.endCard)} />
              </dl>
            </article>
          ))}
        </div>
      )}

      <Modal open={!!editing} onClose={() => setEditing(null)} title={editing?.id ? "Edit brief" : "New brief"}>
        {editing && (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save(); }}>
            <div><label className="label" htmlFor="b-name">Name</label><input id="b-name" className="field" value={editing.name} onChange={(e) => set("name", e.target.value)} required /></div>
            <div><label className="label" htmlFor="b-product">Product</label><input id="b-product" className="field" value={editing.product} onChange={(e) => set("product", e.target.value)} required /></div>
            <div><label className="label" htmlFor="b-aud">Audience</label><input id="b-aud" className="field" value={editing.audience} onChange={(e) => set("audience", e.target.value)} required /></div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="sm:col-span-1"><label className="label" htmlFor="b-tone">Tone</label><input id="b-tone" className="field" value={editing.tone} onChange={(e) => set("tone", e.target.value)} /></div>
              <div><label className="label" htmlFor="b-dur">Duration (s)</label><input id="b-dur" type="number" min={4} max={60} step={0.5} className="field" value={editing.durationSec} onChange={(e) => set("durationSec", Number(e.target.value))} /></div>
              <div><label className="label" htmlFor="b-ar">Aspect ratio</label>
                <select id="b-ar" className="field" value={editing.aspectRatio} onChange={(e) => set("aspectRatio", e.target.value)}><option>16:9</option><option>9:16</option><option>1:1</option></select></div>
            </div>
            <div><label className="label" htmlFor="b-notes">Brand notes</label><textarea id="b-notes" rows={3} className="field" value={editing.brandNotes} onChange={(e) => set("brandNotes", e.target.value)} /></div>
            <EndCardEditor value={editing.endCard} onChange={(endCard) => setEditing((e) => (e ? { ...e, endCard } : e))} />
            <details className="rounded-lg border border-line p-3" open={filledFields(editing.direction).length > 0}>
              <summary className="cursor-pointer text-sm font-semibold text-white">Creative direction (optional, for Directed runs)</summary>
              <p className="mt-2 text-xs text-muted">
                Used only when you run a pipeline in <b>Directed</b> or <b>Both</b> mode. Each field goes to the stage that needs it, and that stage&apos;s vendor turns it into its output and the image/video prompts. Leave a field empty to let the AI decide it. Creative runs ignore this section.
              </p>
              <div className="mt-3 space-y-3">
                {DIRECTION_FIELDS.map((f) => (
                  <div key={f.key}>
                    <label className="label" htmlFor={`d-${f.key}`}>{f.label}</label>
                    <textarea id={`d-${f.key}`} rows={f.key === "storyboard" ? 6 : 3} maxLength={DIRECTION_MAX_CHARS} className="field" placeholder={f.hint} value={editing.direction[f.key]} onChange={(e) => setDir(f.key, e.target.value)} />
                  </div>
                ))}
              </div>
            </details>
            <AssetUploads value={editing.assets} onChange={(assets) => setEditing((e) => (e ? { ...e, assets } : e))} />
            {formError && <div role="alert" className="text-sm text-red-300">{formError}</div>}
            <div className="flex justify-end gap-2">
              <button type="button" className="btn" onClick={() => setEditing(null)}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? "Saving…" : "Save brief"}</button>
            </div>
          </form>
        )}
      </Modal>
    </>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="grid grid-cols-[88px_1fr] gap-2">
      <dt className="text-muted">{k}</dt>
      <dd className="min-w-0 break-words text-slate-200">{v}</dd>
    </div>
  );
}
