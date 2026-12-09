import type { StageId } from "@/config/capabilities";
import type { AssetImage, AssetSlot, BriefAssets, EndCardSettings } from "./types";

/**
 * User uploads on a brief, one group per image stage. Images are matched by position:
 * character photo 1 -> cast member 1, location photo 1 -> location 1, angle photo 1 -> shot 1.
 * The product group applies to the single product image (all photos are references; the first replaces).
 */
export const ASSET_SLOTS: { slot: AssetSlot; stage: StageId; label: string; hint: string; max: number }[] = [
  { slot: "product", stage: "productImage", label: "Product image", hint: "Photos of the real product. Replace uses the first photo; Reference uses all of them. A sheet of several views in one image is split into one image per view.", max: 6 },
  { slot: "characters", stage: "characterImage", label: "Character sheets", hint: "One photo per person, in cast order: photo 1 is the main character, photo 2 the next, and so on.", max: 3 },
  { slot: "locations", stage: "locationImage", label: "Settings (locations)", hint: "One photo per location, in order: photo 1 is the first location the Scene stage lists.", max: 3 },
  { slot: "angles", stage: "shotSetting", label: "Camera angles (shot settings)", hint: "One photo per shot, in order: photo 1 is shot 1. Shots without a photo are generated.", max: 6 },
];

export const ALLOWED_UPLOAD_MIME = ["image/png", "image/jpeg", "image/webp"];
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export function slotForStage(stage: StageId): AssetSlot | undefined {
  return ASSET_SLOTS.find((s) => s.stage === stage)?.slot;
}

export function hasAssets(a?: BriefAssets): boolean {
  return !!a && Object.values(a).some((g) => !!g?.images.length);
}

/** Drops empty groups so a brief without uploads stores {}. */
export function normalizeAssets(a: unknown): BriefAssets {
  const out: BriefAssets = {};
  if (!a || typeof a !== "object") return out;
  for (const { slot, max } of ASSET_SLOTS) {
    const g = (a as any)[slot];
    const images: AssetImage[] = Array.isArray(g?.images)
      ? g.images.filter((i: any) => typeof i?.path === "string" && typeof i?.mime === "string").slice(0, max).map((i: any) => ({ path: i.path, mime: i.mime }))
      : [];
    if (images.length) out[slot] = { asReference: !!g.asReference, images };
  }
  return out;
}

export type AssetUse =
  | { kind: "replace"; image: AssetImage }
  | { kind: "reference"; images: AssetImage[] };

/** What the user's uploads do for item `index` (the position in the stage's prompt list) of an image stage. */
export function assetUseFor(stage: StageId, index: number, assets?: BriefAssets): AssetUse | null {
  const slot = slotForStage(stage);
  const g = slot ? assets?.[slot] : undefined;
  if (!g?.images.length) return null;
  if (slot === "product") return g.asReference ? { kind: "reference", images: g.images } : { kind: "replace", image: g.images[0] };
  const img = g.images[index];
  if (!img) return null;
  return g.asReference ? { kind: "reference", images: [img] } : { kind: "replace", image: img };
}

/** Text added to the prompt when an upload is used as a reference. */
export function referenceNote(stage: StageId, count: number): string {
  const what =
    stage === "productImage" ? "the product" : stage === "characterImage" ? "this person (face, build, hair, skin tone)" : stage === "locationImage" ? "this place" : "this camera angle and set";
  const photos = count > 1 ? `the first ${count} reference photos` : "the first reference photo";
  return `\nIMPORTANT: ${photos} ${count > 1 ? "are" : "is"} a real photo of ${what} supplied by the client. Reproduce it faithfully; it overrides any description above that conflicts with it.`;
}

/** Text stored as the "prompt" of an item that used the upload instead of generating. */
export const REPLACED_PROMPT = "(Not generated: the brief's uploaded image was used as-is.)";

export const DEFAULT_END_CARD: EndCardSettings = { enabled: false, logo: null, text: "", logoOnly: false, background: "#ffffff" };

/**
 * The line under the logo on the end card: none for "logo only" (when there is a logo to show),
 * else the brief's end line, else the tagline the script wrote.
 */
export function endCardText(ec: Pick<EndCardSettings, "logo" | "text" | "logoOnly">, tagline: string | undefined): string {
  if (ec.logoOnly && ec.logo) return "";
  return ec.text?.trim() || String(tagline ?? "").trim();
}

export function normalizeEndCard(e: unknown): EndCardSettings {
  const x = (e && typeof e === "object" ? e : {}) as any;
  const logo = x.logo && typeof x.logo.path === "string" && typeof x.logo.mime === "string" ? { path: x.logo.path, mime: x.logo.mime } : null;
  return {
    enabled: !!x.enabled,
    logo,
    text: typeof x.text === "string" ? x.text.trim().slice(0, 80) : "",
    logoOnly: !!x.logoOnly,
    background: typeof x.background === "string" && /^#[0-9a-fA-F]{6}$/.test(x.background) ? x.background : "#ffffff",
  };
}
