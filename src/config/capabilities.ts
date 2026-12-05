import type { Modality, Vendor } from "./models";

/**
 * Data-driven capability matrix. Edit this table to change which vendor may run which stage.
 * A vendor NEVER runs a stage this matrix does not allow; the planner/runner enforce it.
 */
export type StageId =
  | "script"
  | "character"
  | "characterImage"
  | "productImage"
  | "scene"
  | "actions"
  | "lighting"
  | "camera"
  | "locationImage"
  | "shotSetting"
  | "keyframes"
  | "video";

export interface StageCapability {
  modality: Modality;
  vendors: Vendor[];
}

export const STAGE_ORDER: StageId[] = [
  "script",
  "character",
  "characterImage",
  "productImage",
  "scene",
  "actions",
  "lighting",
  "camera",
  "locationImage",
  "shotSetting",
  "keyframes",
  "video",
];

export const CAPABILITY_MATRIX: Record<StageId, StageCapability> = {
  script: { modality: "text", vendors: ["openai", "anthropic", "gemini"] },
  character: { modality: "text", vendors: ["openai", "anthropic", "gemini"] },
  characterImage: { modality: "image", vendors: ["openai", "gemini", "bytedance"] },
  productImage: { modality: "image", vendors: ["openai", "gemini", "bytedance"] },
  scene: { modality: "text", vendors: ["openai", "anthropic", "gemini"] },
  actions: { modality: "text", vendors: ["openai", "anthropic", "gemini"] },
  lighting: { modality: "text", vendors: ["openai", "anthropic", "gemini"] },
  camera: { modality: "text", vendors: ["openai", "anthropic", "gemini"] },
  locationImage: { modality: "image", vendors: ["openai", "gemini", "bytedance"] },
  shotSetting: { modality: "image", vendors: ["openai", "gemini", "bytedance"] },
  keyframes: { modality: "image", vendors: ["openai", "gemini", "bytedance"] },
  // OpenAI Sora API was shut down on 2026-09-24. Video: Gemini Omni Flash (Veo's replacement) and ByteDance Seedance.
  video: { modality: "video", vendors: ["gemini", "bytedance"] },
};

export function eligibleVendors(stage: StageId): Vendor[] {
  return CAPABILITY_MATRIX[stage].vendors;
}

export function isEligible(stage: StageId, vendor: Vendor): boolean {
  return CAPABILITY_MATRIX[stage].vendors.includes(vendor);
}

/**
 * Stages a pipeline drops automatically, by its video vendor. Seedance (ByteDance) refuses any input image
 * that looks like a real person, AI-generated faces included, so photoreal character sheets are useless to it.
 * The cast's text description still reaches the video prompt.
 */
export const SKIPPED_FOR_VIDEO_VENDOR: Partial<Record<Vendor, { stages: StageId[]; reason: string }>> = {
  bytedance: { stages: ["characterImage"], reason: "Seedance refuses images of realistic people, so character sheets are skipped; the cast description still goes into the video prompt." },
};

/** The spec that actually runs: drops the stages its video vendor cannot use. */
export function effectiveSpec<T extends Partial<Record<StageId, Vendor>>>(spec: T): T {
  const skip = spec.video ? SKIPPED_FOR_VIDEO_VENDOR[spec.video]?.stages : undefined;
  if (!skip?.length) return spec;
  const out = { ...spec };
  for (const s of skip) delete out[s];
  return out;
}
