import OpenAI, { toFile } from "openai";
import { CHEAP_TEXT_MODEL } from "@/config/models";
import { readKey } from "@/config/env";
import { BaseAdapter, referencePrompt } from "./base";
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

const IMAGE_SIZE: Record<string, string> = { "16:9": "1536x1024", "9:16": "1024x1536", "1:1": "1024x1024" };

/** User message content: labelled images first (vision), then the prompt. */
function userContent(req: TextRequest): any {
  if (!req.images?.length) return req.prompt;
  return [
    ...req.images.flatMap((img, i) => [
      { type: "text", text: `Image ${i + 1}${img.label ? `: ${img.label}` : ""}` },
      { type: "image_url", image_url: { url: `data:${img.mime};base64,${img.bytes.toString("base64")}` } },
    ]),
    { type: "text", text: req.prompt },
  ];
}

export class OpenAIAdapter extends BaseAdapter {
  vendor = "openai" as const;
  capabilities = { text: true, image: true, video: false };

  private client() {
    return new OpenAI({ apiKey: readKey("openai") });
  }

  protected async rawText(req: TextRequest, model: string): Promise<RawText> {
    const t0 = Date.now();
    let ttftMs: number | undefined;
    const stream = await this.client().chat.completions.create(
      {
        model,
        stream: true,
        stream_options: { include_usage: true },
        messages: [
          { role: "system", content: req.system },
          { role: "user", content: req.prompt },
        ],
      },
      { signal: req.signal },
    );
    let text = "";
    let tokensIn = 0;
    let tokensOut = 0;
    for await (const chunk of stream) {
      const delta = chunk.choices?.[0]?.delta?.content;
      if (delta) {
        ttftMs ??= Date.now() - t0;
        text += delta;
      }
      if (chunk.usage) {
        tokensIn = chunk.usage.prompt_tokens;
        tokensOut = chunk.usage.completion_tokens;
      }
    }
    return { text, tokensIn, tokensOut, ttftMs };
  }

  protected async rawStructured(req: StructuredRequest, jsonSchema: unknown, model: string): Promise<RawText> {
    const res = await this.client().chat.completions.create(
      {
        model,
        messages: [
          { role: "system", content: req.system },
          { role: "user", content: userContent(req) },
        ],
        response_format: { type: "json_schema", json_schema: { name: req.schemaName, strict: true, schema: jsonSchema as Record<string, unknown> } },
      },
      { signal: req.signal },
    );
    const choice = res.choices[0];
    if (choice?.message?.refusal) throw new RefusalError(choice.message.refusal);
    if (choice?.finish_reason === "content_filter") throw new RefusalError("OpenAI content filter blocked the response");
    return {
      text: choice?.message?.content ?? "",
      tokensIn: res.usage?.prompt_tokens ?? 0,
      tokensOut: res.usage?.completion_tokens ?? 0,
    };
  }

  protected async rawImage(req: ImageRequest, model: string) {
    try {
      const size = (IMAGE_SIZE[req.aspectRatio] ?? "1024x1024") as any;
      const refs = req.references ?? [];
      // with reference images, the edit endpoint takes them as inputs (GPT image models accept up to 16)
      const res = refs.length
        ? await this.client().images.edit(
            {
              model,
              prompt: referencePrompt(req.prompt, refs),
              image: await Promise.all(refs.map((r, i) => toFile(r.bytes, `ref-${i + 1}.${r.mime.split("/")[1] ?? "png"}`, { type: r.mime }))),
              size,
              n: 1,
            },
            { signal: req.signal },
          )
        : await this.client().images.generate({ model, prompt: req.prompt, size, n: 1 }, { signal: req.signal });
      const b64 = res.data?.[0]?.b64_json;
      if (!b64) throw new ProviderError("OpenAI returned no image data");
      return { bytes: Buffer.from(b64, "base64"), mime: "image/png" };
    } catch (err: any) {
      if (err?.code === "moderation_blocked" || /safety system|moderation/i.test(String(err?.message))) throw new RefusalError(String(err.message));
      throw err;
    }
  }

  /** OpenAI has no video API since the Sora API shutdown (2026-09-24). */
  protected async rawVideo(_req: VideoRequest): Promise<never> {
    throw new UnsupportedError("OpenAI has no video generation (Sora API was shut down)");
  }

  async testConnection() {
    const t0 = Date.now();
    if (this.isMock()) return { ok: true, message: "mock mode: no real call made", latencyMs: 0 };
    try {
      await this.client().models.retrieve(CHEAP_TEXT_MODEL.openai!);
      return { ok: true, message: "key accepted (free model lookup)", latencyMs: Date.now() - t0 };
    } catch (e: any) {
      return { ok: false, message: String(e?.message ?? e).slice(0, 200), latencyMs: Date.now() - t0 };
    }
  }
}
