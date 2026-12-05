import type { Vendor } from "@/config/models";

export type DirectorStyle = "realistic" | "creative";

export interface DirectorVendors {
  /** writes the script, the character sheets, the shot breakdown, and does every check and pick */
  script: Vendor;
  /** reference images and keyframes */
  image: Vendor;
  /** one clip per shot */
  video: Vendor;
}

export interface DirectorConfig {
  vendors: DirectorVendors;
  models: { script: string; image: string; video: string };
  style: DirectorStyle;
  /** only on runs made before the cap was removed (2026-12-05); never enforced now */
  runCapUsd?: number;
  /** allowed shot length: at least 4 s and within the video model's clip range */
  shotSec: { min: number; max: number };
  /** regenerations allowed after a failed check (the user's rule: one) */
  maxRegenerations: number;
  /**
   * "scene" (default since 2026-12-01): shots in one place and moment are generated as ONE continuous take;
   * "shot": one clip per shot (runs made before scenes have no value here, which means "shot").
   */
  unit?: "shot" | "scene";
  /** longest take the video model makes in scene mode (seconds) */
  sceneMaxSec?: number;
  /** add the short craft text (craft.ts) to every video prompt; undefined (older runs) means yes. Off = the same prompt without it, to compare. */
  useCraftText?: boolean;
}

export interface EstimateLine {
  label: string;
  count: number;
  usd: number;
}
export interface DirectorEstimate {
  lines: EstimateLine[];
  totalUsd: number;
  real: boolean;
}

/** Where a reference image comes from. */
export type RefKind = "character" | "product" | "location" | "prop";

export const DIRECTOR_PHASES = ["script", "references", "breakdown", "keyframes", "video", "stitch", "review"] as const;
export type DirectorPhase = (typeof DIRECTOR_PHASES)[number];
