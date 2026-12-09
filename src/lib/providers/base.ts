import type { z } from "zod";
import { MODELS, MOCK_LATENCY, type Modality, type Vendor } from "@/config/models";
import { mockLatencyCapMs, redact } from "@/config/env";
import {
  CancelledError,
  ProviderError,
  RefusalError,
  UnsupportedError,
  type CallRecord,
  type CostInput,
  type ImageRequest,
  type ImageResult,
  type ProviderAdapter,
  type RawText,
  type StructuredRequest,
  type StructuredResult,
  type TextRequest,
  type TextResult,
  type VideoRequest,
  type VideoResult,
} from "./types";
import { mockDirective, mockImageSvg, mockStructuredText, mockVideoBytes, rngFrom } from "./mock";
import { directorMockObject } from "./mock-director";
import type { StageId } from "@/config/capabilities";

let recorder: ((r: CallRecord) => void) | null = null;
export function setCallRecorder(fn: ((r: CallRecord) => void) | null) {
  recorder = fn;
}

export const REPAIR_MARKER = "[[repair-attempt]]";

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new CancelledError());
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new CancelledError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function statusOf(err: any): number | undefined {
  const s = err?.status ?? err?.statusCode ?? err?.response?.status ?? err?.code;
  return typeof s === "number" ? s : undefined;
}

export function isRetryable(err: unknown): boolean {
  if (err instanceof RefusalError || err instanceof UnsupportedError || err instanceof CancelledError) return false;
  if (err instanceof ProviderError && err.retryable) return true;
  const s = statusOf(err);
  if (s === 429 || (s !== undefined && s >= 500 && s < 600)) return true;
  if (isRateLimit(err)) return true;
  const code = String((err as any)?.code ?? "");
  const msg = String((err as any)?.message ?? "");
  return /ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up/i.test(code + " " + msg);
}

export interface RetryOptions {
  maxRetries?: number;
  baseMs?: number;
  signal?: AbortSignal;
  /** minimum wait after a 429 (rate limit), for APIs with per-minute quotas */
  rateLimitMinMs?: number;
}

function isRateLimit(err: unknown): boolean {
  return statusOf(err) === 429 || /RESOURCE_EXHAUSTED|rate limit|quota/i.test(String((err as any)?.message ?? ""));
}

/** Retry with exponential backoff + jitter on 429 / 5xx / network errors. */
export async function withRetry<T>(
  fn: () => Promise<T>,
  opts: RetryOptions = {},
): Promise<{ value: T; retries: number }> {
  const max = opts.maxRetries ?? 3;
  const base = opts.baseMs ?? Number(process.env.RETRY_BASE_MS ?? 1000);
  let retries = 0;
  for (;;) {
    if (opts.signal?.aborted) throw new CancelledError();
    try {
      return { value: await fn(), retries };
    } catch (err) {
      if (opts.signal?.aborted) throw new CancelledError();
      if (!isRetryable(err) || retries >= max) throw err;
      let delay = base * 2 ** retries * (0.5 + Math.random() * 0.5);
      if (opts.rateLimitMinMs && isRateLimit(err)) delay = Math.max(delay, opts.rateLimitMinMs * (1 + retries) * (0.8 + Math.random() * 0.4));
      retries++;
      await sleep(delay, opts.signal);
    }
  }
}

/** The text that goes with reference images: what each image is and how to use it. Same wording for every vendor. */
export function referencePrompt(prompt: string, refs: { label?: string }[] | undefined): string {
  if (!refs?.length) return prompt;
  const list = refs.map((r, i) => `Reference image ${i + 1}: ${r.label ?? "reference"}.`).join("\n");
  return `${prompt}\n\n${list}\nMatch the reference images exactly: same place, same people (face, hair, body, wardrobe) and same product (shape, colours, label). Compose them into this new image; do not copy a reference image as it is.`;
}

export function extractJson(text: string): unknown {
  let t = text.trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) t = fence[1].trim();
  try {
    return JSON.parse(t);
  } catch {
    const s = t.indexOf("{");
    const e = t.lastIndexOf("}");
    if (s >= 0 && e > s) return JSON.parse(t.slice(s, e + 1));
    throw new Error("response is not valid JSON");
  }
}

export class SchemaError extends Error {
  raw: string;
  constructor(message: string, raw: string) {
    super(message);
    this.name = "SchemaError";
    this.raw = raw;
  }
}

export interface AdapterOptions {
  /** decides at call time whether this vendor is mocked (no key, or global MOCK_MODE) */
  mockResolver: () => boolean;
  retryBaseMs?: number;
}

export abstract class BaseAdapter implements ProviderAdapter {
  abstract vendor: Vendor;
  abstract capabilities: Record<Modality, boolean>;
  protected opts: AdapterOptions;

  constructor(opts: AdapterOptions) {
    this.opts = opts;
  }

  isMock(): boolean {
    return this.opts.mockResolver();
  }

  // ---- vendor-specific hooks (API parameters only, never prompt content) ----
  protected abstract rawText(req: TextRequest, model: string): Promise<RawText>;
  protected abstract rawStructured(req: StructuredRequest, jsonSchema: unknown, model: string): Promise<RawText>;
  protected abstract rawImage(req: ImageRequest, model: string): Promise<{ bytes: Buffer; mime: string }>;
  protected abstract rawVideo(req: VideoRequest, model: string): Promise<{ bytes: Buffer; mime: string; seconds: number }>;
  abstract testConnection(): Promise<{ ok: boolean; message: string; latencyMs: number }>;

  modelFor(modality: Modality, override?: string): string {
    const m = override ?? MODELS[this.vendor][modality]?.id;
    if (!m) throw new UnsupportedError(`${this.vendor} has no ${modality} model`);
    return m;
  }

  estimateCost(modality: Modality, input: CostInput): number {
    const spec = MODELS[this.vendor][modality] as any;
    if (!spec) return 0;
    if (modality === "text")
      return ((input.tokensIn ?? 0) * spec.pricing.inPerMTok + (input.tokensOut ?? 0) * spec.pricing.outPerMTok) / 1e6;
    if (modality === "image") return (input.images ?? 1) * spec.pricing.perImage + (input.inputImages ?? 0) * (spec.pricing.perInputImage ?? 0);
    return (input.seconds ?? 4) * spec.pricing.perSecond;
  }

  private record(r: Omit<CallRecord, "vendor" | "mock">, mock: boolean) {
    try {
      recorder?.({ ...r, vendor: this.vendor, mock, request: redact(r.request), response: r.response ? redact(r.response) : undefined, error: r.error ? redact(r.error) : undefined });
    } catch {
      /* logging must never break a call */
    }
  }

  private async simulate(modality: Modality, key: string, signal?: AbortSignal): Promise<number> {
    const [lo, hi] = MOCK_LATENCY[modality];
    let ms = lo + rngFrom(key).next() * (hi - lo);
    const cap = mockLatencyCapMs();
    if (cap !== undefined) ms = Math.min(ms, cap);
    await sleep(ms, signal);
    return Math.round(ms);
  }

  private checkMockDirectives(prompt: string, stage?: StageId) {
    if (mockDirective(prompt, "refuse", this.vendor, stage))
      throw new RefusalError(`[mock] ${this.vendor} refused this request (content policy)`);
    if (mockDirective(prompt, "fail", this.vendor, stage)) throw new ProviderError(`[mock] ${this.vendor} simulated failure`, 500);
  }

  // ---------------------------------------------------------------- text
  async generateText(req: TextRequest): Promise<TextResult> {
    const model = this.modelFor("text", req.model);
    const mock = this.isMock();
    const t0 = Date.now();
    try {
      let raw: RawText;
      let retries = 0;
      if (mock) {
        this.checkMockDirectives(req.prompt, req.stageId);
        const ms = await this.simulate("text", `${this.vendor}|${req.prompt}`, req.signal);
        const text = `[mock ${this.vendor}] ${req.prompt.slice(0, 160)}`;
        raw = { text, tokensIn: Math.ceil((req.system.length + req.prompt.length) / 4), tokensOut: Math.ceil(text.length / 4), ttftMs: Math.round(ms * 0.3) };
      } else {
        const r = await withRetry(() => this.rawText(req, model), { signal: req.signal, baseMs: this.opts.retryBaseMs });
        raw = r.value;
        retries = r.retries;
      }
      const latencyMs = Date.now() - t0;
      const costUsd = this.estimateCost("text", raw);
      this.record({ ctx: req.ctx, model, op: "text", request: req.prompt.slice(0, 400), response: raw.text.slice(0, 400), tokensIn: raw.tokensIn, tokensOut: raw.tokensOut, costUsd, latencyMs }, mock);
      return { ...raw, model, latencyMs, costUsd, mock, retries };
    } catch (err) {
      this.record({ ctx: req.ctx, model, op: "text", request: req.prompt.slice(0, 400), costUsd: 0, latencyMs: Date.now() - t0, error: String((err as Error)?.message ?? err) }, mock);
      throw err;
    }
  }

  // ---------------------------------------------------------- structured
  private async structuredOnce(req: StructuredRequest, jsonSchema: unknown, model: string, attempt: number, mock: boolean): Promise<RawText & { retries: number }> {
    if (mock) {
      this.checkMockDirectives(req.prompt, req.stageId);
      const ms = await this.simulate("text", `${this.vendor}|${req.stageId}|${req.prompt}|${attempt}`, req.signal);
      const text =
        attempt === 0 && mockDirective(req.prompt, "badjson", this.vendor, req.stageId)
          ? '{ "oops": this is not valid json'
          : req.schemaName.startsWith("director_")
            ? JSON.stringify(directorMockObject(req.schemaName, req.meta?.director ?? {}, req.prompt.replace(REPAIR_MARKER, "")))
            : mockStructuredText(req.stageId as StageId, this.vendor, req.meta ?? {}, req.prompt.replace(REPAIR_MARKER, ""));
      return { text, tokensIn: Math.ceil((req.system.length + req.prompt.length) / 4), tokensOut: Math.ceil(text.length / 4), ttftMs: Math.round(ms * 0.3), retries: 0 };
    }
    const r = await withRetry(() => this.rawStructured(req, jsonSchema, model), { signal: req.signal, baseMs: this.opts.retryBaseMs });
    return { ...r.value, retries: r.retries };
  }

  /**
   * Structured output with Zod validation and ONE automatic repair retry.
   * The repair prompt is built by this shared code, so it is identical for every vendor.
   */
  async generateStructured<T>(req: StructuredRequest, schema: z.ZodType<T>): Promise<StructuredResult<T>> {
    const model = this.modelFor("text", req.model);
    const mock = this.isMock();
    const t0 = Date.now();
    const jsonSchema = toJsonSchema(schema);
    let tokensIn = 0;
    let tokensOut = 0;
    let retries = 0;
    let ttftMs: number | undefined;
    let lastRaw = "";
    let lastIssue = "";
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const callReq: StructuredRequest =
          attempt === 0
            ? req
            : {
                ...req,
                prompt: `${req.prompt}\n\n${REPAIR_MARKER}\nYour previous reply failed validation: ${lastIssue}\nPrevious reply:\n${lastRaw.slice(0, 4000)}\nReturn the corrected JSON object only.`,
              };
        const raw = await this.structuredOnce(callReq, jsonSchema, model, attempt, mock);
        tokensIn += raw.tokensIn;
        tokensOut += raw.tokensOut;
        retries += raw.retries + attempt;
        ttftMs ??= raw.ttftMs;
        lastRaw = raw.text;
        let parsed: unknown;
        try {
          parsed = extractJson(raw.text);
        } catch (e) {
          lastIssue = (e as Error).message;
          continue;
        }
        const res = schema.safeParse(parsed);
        if (res.success) {
          const latencyMs = Date.now() - t0;
          const costUsd = this.estimateCost("text", { tokensIn, tokensOut });
          this.record({ ctx: req.ctx, model, op: `structured:${req.schemaName}`, request: req.prompt.slice(0, 400), response: raw.text.slice(0, 400), tokensIn, tokensOut, costUsd, latencyMs }, mock);
          return { data: res.data, text: raw.text, tokensIn, tokensOut, ttftMs, model, latencyMs, costUsd, mock, retries, schemaValid: true, repaired: attempt > 0 };
        }
        lastIssue = res.error.issues.slice(0, 6).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
      }
      throw new SchemaError(`Schema validation failed after repair retry: ${lastIssue}`, lastRaw);
    } catch (err) {
      // a call can fail after the vendor billed it (Claude at max_tokens): count those tokens too
      if (err instanceof ProviderError) {
        tokensIn += err.tokensIn ?? 0;
        tokensOut += err.tokensOut ?? 0;
      }
      const costUsd = this.estimateCost("text", { tokensIn, tokensOut });
      if (err instanceof ProviderError) err.costUsd = costUsd;
      this.record({ ctx: req.ctx, model, op: `structured:${req.schemaName}`, request: req.prompt.slice(0, 400), response: lastRaw.slice(0, 400), tokensIn, tokensOut, costUsd, latencyMs: Date.now() - t0, error: String((err as Error)?.message ?? err) }, mock);
      throw err;
    }
  }

  // --------------------------------------------------------------- image
  async generateImage(req: ImageRequest): Promise<ImageResult> {
    if (!this.capabilities.image) throw new UnsupportedError(`${this.vendor} does not support image generation`);
    const model = this.modelFor("image", req.model);
    const mock = this.isMock();
    const t0 = Date.now();
    try {
      let out: { bytes: Buffer; mime: string };
      let retries = 0;
      if (mock) {
        this.checkMockDirectives(req.prompt, req.stageId);
        await this.simulate("image", `${this.vendor}|${req.prompt}`, req.signal);
        out = { bytes: mockImageSvg(req.prompt, req.aspectRatio, req.meta?.label ?? "image"), mime: "image/svg+xml" };
      } else {
        const r = await withRetry(() => this.rawImage(req, model), { signal: req.signal, baseMs: this.opts.retryBaseMs });
        out = r.value;
        retries = r.retries;
      }
      const latencyMs = Date.now() - t0;
      const costUsd = this.estimateCost("image", { images: 1, inputImages: req.references?.length ?? 0 });
      this.record({ ctx: req.ctx, model, op: "image", request: req.prompt.slice(0, 400), response: `${out.mime} ${out.bytes.length} bytes`, costUsd, latencyMs }, mock);
      return { ...out, model, latencyMs, costUsd, mock, retries };
    } catch (err) {
      this.record({ ctx: req.ctx, model, op: "image", request: req.prompt.slice(0, 400), costUsd: 0, latencyMs: Date.now() - t0, error: String((err as Error)?.message ?? err) }, mock);
      throw err;
    }
  }

  // --------------------------------------------------------------- video
  async generateVideo(req: VideoRequest): Promise<VideoResult> {
    if (!this.capabilities.video) throw new UnsupportedError(`${this.vendor} does not support video generation`);
    const model = this.modelFor("video", req.model);
    const mock = this.isMock();
    const t0 = Date.now();
    try {
      let out: { bytes: Buffer; mime: string; seconds: number };
      let retries = 0;
      if (mock) {
        this.checkMockDirectives(req.prompt, req.stageId);
        await this.simulate("video", `${this.vendor}|${req.prompt}`, req.signal);
        out = { bytes: mockVideoBytes(req.prompt), mime: "video/mp4", seconds: 2 };
      } else {
        // video quotas are per minute: wait 30 s, 60 s, 90 s... after a rate-limit error
        const r = await withRetry(() => this.rawVideo(req, model), { signal: req.signal, baseMs: this.opts.retryBaseMs, maxRetries: 4, rateLimitMinMs: Number(process.env.VIDEO_RATE_LIMIT_WAIT_MS ?? 30_000) });
        out = r.value;
        retries = r.retries;
      }
      const latencyMs = Date.now() - t0;
      // real calls are billed for the seconds actually generated (e.g. Omni rounds clips up to 3 s)
      const costUsd = this.estimateCost("video", { seconds: mock ? req.durationSec : out.seconds });
      this.record({ ctx: req.ctx, model, op: "video", request: req.prompt.slice(0, 400), response: `${out.mime} ${out.bytes.length} bytes`, costUsd, latencyMs }, mock);
      return { ...out, model, latencyMs, costUsd, mock, retries };
    } catch (err) {
      this.record({ ctx: req.ctx, model, op: "video", request: req.prompt.slice(0, 400), costUsd: 0, latencyMs: Date.now() - t0, error: String((err as Error)?.message ?? err) }, mock);
      throw err;
    }
  }
}

import { z as zod } from "zod";
export function toJsonSchema(schema: z.ZodType<any>): any {
  const js: any = zod.toJSONSchema(schema as any);
  delete js.$schema;
  return js;
}
