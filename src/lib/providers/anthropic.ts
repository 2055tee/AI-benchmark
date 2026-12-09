import Anthropic from "@anthropic-ai/sdk";
import { readKey } from "@/config/env";
import { CHEAP_TEXT_MODEL } from "@/config/models";
import { BaseAdapter } from "./base";
import {
  ProviderError,
  RefusalError,
  UnsupportedError,
  type ImageRequest,
  type RawText,
  type StructuredRequest,
  type TextRequest,
  type VideoRequest,
} from "./types";

/**
 * Claude's structured outputs reject some JSON-schema constraints (numeric and string bounds,
 * maxItems, minItems above 1). Drop them from the schema sent to Claude; the app still validates
 * every result against the full Zod schema afterwards, exactly as for the other vendors. "default" is dropped too:
 * it only adds grammar size, and the Zod defaults are applied after parsing.
 */
const UNSUPPORTED = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minLength", "maxLength", "maxItems", "default"];
export function claudeSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(claudeSchema);
  if (!node || typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    if (UNSUPPORTED.includes(k)) continue;
    if (k === "minItems" && typeof v === "number" && v > 1) {
      out[k] = 1;
      continue;
    }
    out[k] = claudeSchema(v);
  }
  return out;
}

/** User message content: labelled images first (vision), then the prompt. */
function userContent(req: TextRequest): any {
  if (!req.images?.length) return req.prompt;
  return [
    ...req.images.flatMap((img, i) => [
      { type: "text", text: `Image ${i + 1}${img.label ? `: ${img.label}` : ""}` },
      { type: "image", source: { type: "base64", media_type: img.mime, data: img.bytes.toString("base64") } },
    ]),
    { type: "text", text: req.prompt },
  ];
}

/** Claude: text and structured JSON only. No image/video generation exists. */
export class AnthropicAdapter extends BaseAdapter {
  vendor = "anthropic" as const;
  capabilities = { text: true, image: false, video: false };

  private client() {
    return new Anthropic({ apiKey: readKey("anthropic") });
  }

  protected async rawText(req: TextRequest, model: string): Promise<RawText> {
    const t0 = Date.now();
    let ttftMs: number | undefined;
    const stream = this.client().messages.stream(
      { model, max_tokens: 4096, system: req.system, messages: [{ role: "user", content: userContent(req) }] },
      { signal: req.signal },
    );
    stream.on("text", () => {
      ttftMs ??= Date.now() - t0;
    });
    const msg = await stream.finalMessage();
    if ((msg.stop_reason as string) === "refusal") throw new RefusalError("Claude declined this request (refusal)");
    const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    return { text, tokensIn: msg.usage.input_tokens, tokensOut: msg.usage.output_tokens, ttftMs };
  }

  /**
   * Structured output via output_config.format (JSON schema from Zod). Forced tool_choice is
   * rejected by current models such as Opus 5.5, so it is not used. Streams so the large
   * max_tokens (thinking is always on for Opus 5.5) cannot hit an HTTP timeout.
   */
  protected async rawStructured(req: StructuredRequest, jsonSchema: unknown, model: string): Promise<RawText> {
    const stream = this.client().messages.stream(
      {
        model,
        // high effort on the director's planning calls thinks a lot before the JSON; 32k ran out (2026-12-08). Opus 5.5 allows 128k.
        max_tokens: 64000,
        system: req.system,
        messages: [{ role: "user", content: userContent(req) }],
        output_config: {
          ...(req.effort ? { effort: req.effort } : {}),
          format: { type: "json_schema", schema: claudeSchema(jsonSchema) as Record<string, unknown> },
        },
      },
      { signal: req.signal },
    );
    const msg = await stream.finalMessage();
    if ((msg.stop_reason as string) === "refusal") throw new RefusalError("Claude declined this request (refusal)");
    if (msg.stop_reason === "max_tokens") {
      const err = new ProviderError("Claude hit max_tokens before finishing the JSON");
      err.tokensIn = msg.usage.input_tokens;
      err.tokensOut = msg.usage.output_tokens;
      throw err;
    }
    const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    if (!text.trim()) throw new ProviderError("Claude returned no JSON text");
    return { text, tokensIn: msg.usage.input_tokens, tokensOut: msg.usage.output_tokens };
  }

  protected async rawImage(_req: ImageRequest): Promise<never> {
    throw new UnsupportedError("Anthropic has no image generation");
  }
  protected async rawVideo(_req: VideoRequest): Promise<never> {
    throw new UnsupportedError("Anthropic has no video generation");
  }

  async testConnection() {
    const t0 = Date.now();
    if (this.isMock()) return { ok: true, message: "mock mode: no real call made", latencyMs: 0 };
    try {
      await this.client().models.retrieve(CHEAP_TEXT_MODEL.anthropic!);
      return { ok: true, message: "key accepted (free model lookup)", latencyMs: Date.now() - t0 };
    } catch (e: any) {
      return { ok: false, message: String(e?.message ?? e).slice(0, 200), latencyMs: Date.now() - t0 };
    }
  }
}
