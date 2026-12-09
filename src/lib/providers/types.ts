import type { z } from "zod";
import type { Modality, Vendor } from "@/config/models";
import type { StageId } from "@/config/capabilities";
import type { Brief, UpstreamOutputs } from "@/lib/pipeline/types";

/** Extra data only the mock engine reads (real adapters ignore it). */
export interface MockMeta {
  brief?: Brief;
  upstream?: UpstreamOutputs;
  /** "golden" is used to build the frozen canonical upstream for Stage Benchmark */
  seedOverride?: string;
  shotId?: string | null;
  label?: string;
  /** Director pipeline: what a mock answer must line up with (see mock-director.ts) */
  director?: import("./mock-director").DirectorMockContext;
}

export interface CallContext {
  runId?: string;
  nodeId?: string;
}

export interface BaseRequest {
  stageId?: StageId;
  signal?: AbortSignal;
  ctx?: CallContext;
  meta?: MockMeta;
  model?: string;
}

export interface TextRequest extends BaseRequest {
  system: string;
  prompt: string;
  /** images the model looks at (vision), sent before the prompt as "Image 1", "Image 2"... */
  images?: VideoImage[];
  /** how hard the model thinks (Claude's output_config.effort); vendors without it ignore it. Unset = the model's default. */
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
}
export type StructuredRequest = TextRequest & { schemaName: string };

export interface ImageRequest extends BaseRequest {
  prompt: string;
  aspectRatio: string;
  /** labelled reference images to match (shot setting, cast sheets, product sheet, location master) */
  references?: VideoImage[];
}
export interface VideoImage {
  bytes: Buffer;
  mime: string;
  /** who this reference shows, e.g. a cast member's name */
  label?: string;
}
export interface VideoRequest extends BaseRequest {
  prompt: string;
  aspectRatio: string;
  durationSec: number;
  /** the clip starts on this image (the shot's keyframe) */
  firstFrame?: VideoImage;
  /** look/subject references, not literal frames (e.g. the character sheet) */
  references?: VideoImage[];
  /** the prompt already says which attached image is what (the director's REFERENCES section): add no list of its own */
  refsInPrompt?: boolean;
}

interface CommonResult {
  model: string;
  latencyMs: number;
  costUsd: number;
  mock: boolean;
  retries: number;
}
export interface TextResult extends CommonResult {
  text: string;
  tokensIn: number;
  tokensOut: number;
  ttftMs?: number;
}
export interface StructuredResult<T> extends TextResult {
  data: T;
  schemaValid: boolean;
  /** true when the automatic repair retry was needed */
  repaired: boolean;
}
export interface ImageResult extends CommonResult {
  bytes: Buffer;
  mime: string;
}
export interface VideoResult extends CommonResult {
  bytes: Buffer;
  mime: string;
  seconds: number;
}

/** What a vendor call returns before the shared layer validates it */
export interface RawText {
  text: string;
  tokensIn: number;
  tokensOut: number;
  ttftMs?: number;
}

export interface CostInput {
  tokensIn?: number;
  tokensOut?: number;
  images?: number;
  /** reference images sent with an image request (some vendors charge for them) */
  inputImages?: number;
  seconds?: number;
}

export interface ProviderAdapter {
  vendor: Vendor;
  capabilities: Record<Modality, boolean>;
  isMock(): boolean;
  generateText(req: TextRequest): Promise<TextResult>;
  generateStructured<T>(req: StructuredRequest, schema: z.ZodType<T>): Promise<StructuredResult<T>>;
  generateImage(req: ImageRequest): Promise<ImageResult>;
  generateVideo(req: VideoRequest): Promise<VideoResult>;
  estimateCost(modality: Modality, input: CostInput): number;
  testConnection(): Promise<{ ok: boolean; message: string; latencyMs: number }>;
}

/** Vendor content-policy refusal. Shown as the distinct "refused" status. */
export class RefusalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RefusalError";
  }
}
export class UnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedError";
  }
}
export class ProviderError extends Error {
  status?: number;
  retryable: boolean;
  /** tokens the vendor billed for a call that still failed (e.g. Claude stopped at max_tokens) */
  tokensIn?: number;
  tokensOut?: number;
  /** what the failed call cost, set by the shared provider code so the run's spend counts it */
  costUsd?: number;
  constructor(message: string, status?: number, retryable = false) {
    super(message);
    this.name = "ProviderError";
    this.status = status;
    this.retryable = retryable;
  }
}
export class CancelledError extends Error {
  constructor() {
    super("cancelled");
    this.name = "CancelledError";
  }
}

export interface CallRecord {
  ctx?: CallContext;
  vendor: Vendor;
  model: string;
  op: string;
  request: string;
  response?: string;
  tokensIn?: number;
  tokensOut?: number;
  costUsd: number;
  latencyMs: number;
  error?: string;
  mock: boolean;
}
