import type { Vendor } from "@/config/models";
import type { StageId } from "@/config/capabilities";

export interface Brief {
  id: string;
  name: string;
  product: string;
  audience: string;
  tone: string;
  durationSec: number;
  aspectRatio: string;
  brandNotes: string;
  /** optional detailed direction, used only by pipelines run in "directed" mode */
  direction?: CreativeDirection;
  /** optional images the user uploaded, per image stage (see assets.ts) */
  assets?: BriefAssets;
  /** optional branded end card added after the final video */
  endCard?: EndCardSettings;
  /**
   * Only on a Director run's brief snapshot: the client's product photo used for the closing product shot,
   * set when the run starts if the photo is sharp enough (see packshotPhoto). Never stored on the brief itself.
   */
  packshot?: AssetImage | null;
}

export interface EndCardSettings {
  enabled: boolean;
  logo: AssetImage | null;
  /** end line under the logo; empty = the tagline the script stage wrote */
  text: string;
  /** the logo alone, no end line (for a logo image that already contains the slogan); needs a logo */
  logoOnly: boolean;
  /** #rrggbb; no longer set or used (the card's background is read from the logo), kept so stored briefs keep their cache keys */
  background: string;
}

/** Which image stage an upload group belongs to. */
export type AssetSlot = "product" | "characters" | "locations" | "angles";
export interface AssetImage {
  /** file name in data/media */
  path: string;
  mime: string;
}
export interface AssetGroup {
  /** false: the upload replaces the generated image. true: the model still generates, using the upload as a strong reference. */
  asReference: boolean;
  images: AssetImage[];
}
export type BriefAssets = Partial<Record<AssetSlot, AssetGroup>>;

export interface CreativeDirection {
  story: string;
  hero: string;
  setting: string;
  storyboard: string;
  lighting: string;
  camera: string;
}

/** creative: the AI invents the details. directed: each stage follows the brief's creative direction. */
export type PipelineMode = "creative" | "directed";

export interface StyleSettings {
  tone: string;
  visualStyle: string;
  aspectRatio: string;
  durationSec: number;
  extraInstructions: string;
}

/** stage -> vendor assignment for one pipeline (only stages that are present run) */
export type PipelineSpec = Partial<Record<StageId, Vendor>>;

export type NodeStatus =
  | "pending"
  | "running"
  | "success"
  | "failed"
  | "refused"
  | "blocked"
  | "cancelled"
  | "reused";

export const TERMINAL_OK: NodeStatus[] = ["success", "reused"];
export const TERMINAL_BAD: NodeStatus[] = ["failed", "refused", "blocked", "cancelled"];

export interface UpstreamOutputs {
  script?: any;
  character?: any;
  scene?: any;
  actions?: any;
  lighting?: any;
  camera?: any;
}

export interface CompiledPrompt {
  shotId: string | null;
  system: string;
  /** exact final prompt text sent to the vendor */
  text: string;
  /** the raw template text (identical for all vendors by construction) */
  templateText: string;
}
