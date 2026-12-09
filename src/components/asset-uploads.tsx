"use client";
import { useState } from "react";
import { ImagePlus, X } from "lucide-react";
import { api } from "@/lib/client";
import { ALLOWED_UPLOAD_MIME, ASSET_SLOTS, MAX_UPLOAD_BYTES } from "@/lib/pipeline/assets";
import type { AssetGroup, AssetImage, AssetSlot, BriefAssets, EndCardSettings } from "@/lib/pipeline/types";

type SplitResult = { rows: number[] | null; tiles: AssetImage[] };

/** Asks the server to split a sheet of product views into one image per view (free, ffmpeg). */
const splitSheet = (path: string) => api<SplitResult>("/api/uploads/split", { method: "POST", json: { path } });

/** Brief form section: upload images per image stage, and choose replace vs strong reference per group. */
export function AssetUploads({ value, onChange }: { value: BriefAssets; onChange: (v: BriefAssets) => void }) {
  const [busy, setBusy] = useState<AssetSlot | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** the last grid split, so it can be undone */
  const [split, setSplit] = useState<{ text: string; before: AssetImage[] } | null>(null);
  const count = ASSET_SLOTS.reduce((a, s) => a + (value[s.slot]?.images.length ?? 0), 0);

  const setGroup = (slot: AssetSlot, g: AssetGroup | undefined) => {
    const next = { ...value };
    if (g && g.images.length) next[slot] = g;
    else delete next[slot];
    onChange(next);
  };

  /** A product photo that is a sheet of views becomes one image per view (only as many as the slot allows). */
  function splitNote(rows: number[], kept: number, total: number): string {
    return `Your photo was a sheet of ${total} views (${rows.join(" + ")} per row), so it was split into one image per view${kept < total ? `; the first ${kept} were kept (the limit here)` : ""}. Remove any view you do not want.`;
  }

  async function add(slot: AssetSlot, max: number, files: FileList | null) {
    if (!files?.length) return;
    setError(null);
    setSplit(null);
    const cur = value[slot] ?? { asReference: false, images: [] };
    const room = max - cur.images.length;
    const list = [...files].slice(0, Math.max(0, room));
    if (files.length > room) setError(`Only ${max} image${max > 1 ? "s" : ""} allowed here; extra files were skipped.`);
    setBusy(slot);
    const added: AssetGroup["images"] = [];
    try {
      for (const f of list) {
        if (!ALLOWED_UPLOAD_MIME.includes(f.type)) throw new Error(`${f.name}: use a PNG, JPG or WebP image`);
        if (f.size > MAX_UPLOAD_BYTES) throw new Error(`${f.name}: larger than 10 MB`);
        const body = new FormData();
        body.append("file", f);
        const r = await api<{ path: string; mime: string }>("/api/uploads", { method: "POST", body });
        if (slot === "product") {
          const s = await splitSheet(r.path).catch(() => null);
          if (s?.rows && s.tiles.length) {
            const kept = s.tiles.slice(0, Math.max(0, room - added.length));
            added.push(...kept);
            setSplit({ text: splitNote(s.rows, kept.length, s.tiles.length), before: [...cur.images, ...added.slice(0, added.length - kept.length), { path: r.path, mime: r.mime }] });
            continue;
          }
        }
        added.push({ path: r.path, mime: r.mime });
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      if (added.length) setGroup(slot, { ...cur, images: [...cur.images, ...added].slice(0, max) });
      setBusy(null);
    }
  }

  /** "Split views" on a product photo already in the brief. */
  async function splitExisting(slot: AssetSlot, max: number, index: number) {
    const g = value[slot];
    if (!g) return;
    setError(null);
    setSplit(null);
    setBusy(slot);
    try {
      const s = await splitSheet(g.images[index].path);
      if (!s.rows || !s.tiles.length) {
        setError("No sheet of views found in this photo: it is used as one picture.");
        return;
      }
      const others = g.images.length - 1;
      const kept = s.tiles.slice(0, Math.max(1, max - others));
      setSplit({ text: splitNote(s.rows, kept.length, s.tiles.length), before: g.images });
      setGroup(slot, { ...g, images: [...g.images.slice(0, index), ...kept, ...g.images.slice(index + 1)] });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <details className="rounded-lg border border-line p-3" open={count > 0}>
      <summary className="cursor-pointer text-sm font-semibold text-white">Your images (optional){count ? ` · ${count}` : ""}</summary>
      <p className="mt-2 text-xs text-muted">
        Upload your own images for the image stages. By default an upload <b>replaces</b> that image: no generation, no cost, and every pipeline uses the same picture. Tick
        <b> Use as reference</b> to have each image model still generate it, guided by your photo, so you can compare how faithfully each vendor reproduces it. Later stages
        (keyframes, video) use the result either way.
      </p>
      <div className="mt-3 space-y-4">
        {ASSET_SLOTS.map(({ slot, label, hint, max }) => {
          const g = value[slot];
          const imgs = g?.images ?? [];
          return (
            <div key={slot} className="space-y-2" data-testid={`assets-${slot}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="label !mb-0">{label}</span>
                <label className={`flex items-center gap-1.5 text-xs ${imgs.length ? "text-slate-200" : "text-slate-500"}`}>
                  <input
                    type="checkbox"
                    disabled={!imgs.length}
                    checked={!!g?.asReference}
                    onChange={(e) => g && setGroup(slot, { ...g, asReference: e.target.checked })}
                    data-testid={`assets-${slot}-ref`}
                  />
                  Use as reference (still generate)
                </label>
              </div>
              <p className="text-[11px] text-muted">{hint}</p>
              <div className="flex flex-wrap gap-2">
                {imgs.map((im, i) => (
                  <figure key={im.path} className="relative w-24 overflow-hidden rounded-md border border-line bg-bg">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={`/api/media/${im.path}`} alt={`${label} ${i + 1}`} className="block h-20 w-full object-cover" />
                    <figcaption className="flex items-center justify-between px-1 py-0.5 text-[10px] text-muted">
                      {slot === "product" ? (i === 0 ? "main" : `angle ${i + 1}`) : slot === "angles" ? `shot ${i + 1}` : `#${i + 1}`}
                      {slot === "product" && (
                        <button
                          type="button"
                          className="text-accent hover:underline disabled:opacity-50"
                          disabled={busy !== null}
                          title="If this photo shows several views of the product in a grid, split it into one image per view"
                          onClick={() => splitExisting(slot, max, i)}
                          data-testid={`assets-product-split-${i}`}
                        >
                          Split views
                        </button>
                      )}
                    </figcaption>
                    <button
                      type="button"
                      aria-label={`Remove ${label} ${i + 1}`}
                      className="absolute right-0.5 top-0.5 rounded bg-black/70 p-0.5 text-white hover:bg-red-700"
                      onClick={() => setGroup(slot, { asReference: !!g?.asReference, images: imgs.filter((_, j) => j !== i) })}
                    >
                      <X size={12} />
                    </button>
                  </figure>
                ))}
                {imgs.length < max && (
                  <label className="flex h-[100px] w-24 cursor-pointer flex-col items-center justify-center gap-1 rounded-md border border-dashed border-line text-[11px] text-muted hover:border-accent hover:text-slate-200">
                    <ImagePlus size={16} />
                    {busy === slot ? "Uploading…" : "Add"}
                    <input
                      type="file"
                      accept={ALLOWED_UPLOAD_MIME.join(",")}
                      multiple={max > 1}
                      className="hidden"
                      disabled={busy !== null}
                      onChange={(e) => { add(slot, max, e.target.files); e.target.value = ""; }}
                      data-testid={`assets-${slot}-input`}
                    />
                  </label>
                )}
              </div>
              {imgs.length > 0 && (
                <p className="text-[11px] text-slate-400">{g?.asReference ? "Each image model generates this, guided by your photo." : "Your photo is used as-is (not generated)."}</p>
              )}
              {slot === "product" && split && (
                <p className="text-[11px] text-emerald-300" data-testid="assets-product-split-note">
                  {split.text}{" "}
                  <button type="button" className="underline" onClick={() => { setGroup(slot, { asReference: !!g?.asReference, images: split.before.slice(0, max) }); setSplit(null); }}>
                    Undo
                  </button>
                </p>
              )}
            </div>
          );
        })}
      </div>
      {error && <div role="alert" className="mt-3 text-xs text-red-300">{error}</div>}
    </details>
  );
}

export function assetsSummary(a?: BriefAssets): string {
  const parts = ASSET_SLOTS.filter((s) => a?.[s.slot]?.images.length).map((s) => `${s.label.split(" (")[0].toLowerCase()} ${a![s.slot]!.images.length} (${a![s.slot]!.asReference ? "reference" : "replace"})`);
  return parts.join(", ");
}

/** Brief form section: branded end card (checkbox, logo, end line, background colour). */
export function EndCardEditor({ value, onChange }: { value: EndCardSettings; onChange: (v: EndCardSettings) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<EndCardSettings>) => onChange({ ...value, ...patch });

  async function upload(files: FileList | null) {
    const f = files?.[0];
    if (!f) return;
    setError(null);
    if (!ALLOWED_UPLOAD_MIME.includes(f.type)) return setError("Use a PNG, JPG or WebP logo (PNG with a transparent background works best)");
    if (f.size > MAX_UPLOAD_BYTES) return setError("Logo is larger than 10 MB");
    setBusy(true);
    try {
      const body = new FormData();
      body.append("file", f);
      const r = await api<{ path: string; mime: string }>("/api/uploads", { method: "POST", body });
      set({ logo: { path: r.path, mime: r.mime } });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-lg border border-line p-3" data-testid="end-card">
      <label className="flex items-center gap-2 text-sm font-semibold text-white">
        <input type="checkbox" checked={value.enabled} onChange={(e) => set({ enabled: e.target.checked })} data-testid="end-card-enabled" />
        Logo end card at the end of the ad
      </label>
      <p className="mt-1 text-xs text-muted">
        Adds a {END_CARD_SECONDS_LABEL} card after the last shot: your logo exactly as uploaded, with the end line under it (or the logo alone). It is added with ffmpeg (no AI, no cost), so it looks the same in every pipeline.
      </p>
      {value.enabled && (
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-[auto_1fr]">
          <div>
            <span className="label">Logo</span>
            {value.logo ? (
              <figure className="relative w-32 overflow-hidden rounded-md border border-line bg-[repeating-conic-gradient(#3a3f4b_0%_25%,#2a2e38_0%_50%)] bg-[length:12px_12px]">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/api/media/${value.logo.path}`} alt="Logo" className="block h-20 w-full object-contain p-2" />
                <button type="button" aria-label="Remove logo" className="absolute right-0.5 top-0.5 rounded bg-black/70 p-0.5 text-white hover:bg-red-700" onClick={() => set({ logo: null })}>
                  <X size={12} />
                </button>
              </figure>
            ) : (
              <label className="flex h-20 w-32 cursor-pointer flex-col items-center justify-center gap-1 rounded-md border border-dashed border-line text-[11px] text-muted hover:border-accent hover:text-slate-200">
                <ImagePlus size={16} />
                {busy ? "Uploading…" : "Add logo"}
                <input type="file" accept={ALLOWED_UPLOAD_MIME.join(",")} className="hidden" disabled={busy} onChange={(e) => { upload(e.target.files); e.target.value = ""; }} data-testid="end-card-logo-input" />
              </label>
            )}
          </div>
          <div className="space-y-3">
            <div>
              <label className="label" htmlFor="ec-text">End line</label>
              <input
                id="ec-text"
                className="field disabled:opacity-40"
                maxLength={80}
                placeholder="Leave empty to use the tagline the script writes"
                value={value.text}
                disabled={value.logoOnly && !!value.logo}
                onChange={(e) => set({ text: e.target.value })}
              />
              <label className={`mt-2 flex items-center gap-2 text-xs ${value.logo ? "text-slate-200" : "text-slate-500"}`}>
                <input type="checkbox" checked={value.logoOnly} disabled={!value.logo} onChange={(e) => set({ logoOnly: e.target.checked })} data-testid="end-card-logo-only" />
                Logo only, no end line (use this when your logo image already includes the slogan)
              </label>
            </div>
            <p className="text-[11px] text-muted">
              The background comes from your logo: a logo image with its own background in the video&apos;s shape fills the whole card; otherwise the card takes the colour of the
              logo&apos;s edges. A transparent PNG gets a dark card when the logo is light, a white one when it is dark.
            </p>
          </div>
        </div>
      )}
      {value.enabled && !value.logo && <p className="mt-2 text-[11px] text-amber-300">No logo yet: the card will show the end line only.</p>}
      {error && <div role="alert" className="mt-2 text-xs text-red-300">{error}</div>}
    </div>
  );
}

const END_CARD_SECONDS_LABEL = "2.5-second";

export function endCardSummary(e?: EndCardSettings): string {
  if (!e?.enabled) return "off";
  if (e.logoOnly && e.logo) return "logo only";
  return [e.logo ? "logo" : "no logo", e.text ? `“${e.text}”` : "script tagline"].join(", ");
}
