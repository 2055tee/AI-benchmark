import { GoogleGenAI } from "@google/genai";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readKey } from "@/config/env";
import { CHEAP_TEXT_MODEL } from "@/config/models";
import { BaseAdapter, referencePrompt, sleep } from "./base";
import {
  ProviderError,
  RefusalError,
  type ImageRequest,
  type RawText,
  type StructuredRequest,
  type TextRequest,
  type VideoRequest,
} from "./types";

function checkBlocked(res: any) {
  const block = res?.promptFeedback?.blockReason;
  if (block) throw new RefusalError(`Gemini blocked the prompt: ${block}`);
  const fr = res?.candidates?.[0]?.finishReason;
  if (fr && ["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "IMAGE_SAFETY", "RECITATION", "IMAGE_RECITATION", "IMAGE_PROHIBITED_CONTENT"].includes(String(fr)))
    throw new RefusalError(`Gemini stopped the response: ${fr}`);
}

/**
 * Omni input: images first (the shot's keyframe as the first frame, then references such as the
 * character sheet), then the text prompt. Role tags and closing instructions follow Google's Omni guide.
 */
export function omniInput(req: VideoRequest): string | any[] {
  const refs = req.references ?? [];
  if (!req.firstFrame && !refs.length) return req.prompt;
  const image = (img: { bytes: Buffer; mime: string }) => ({ type: "image", data: img.bytes.toString("base64"), mime_type: img.mime });
  const lines: string[] = [];
  if (req.firstFrame) lines.push("<FIRST_FRAME>");
  lines.push(req.prompt);
  if (refs.length && !req.refsInPrompt) {
    for (const [i, r] of refs.entries()) {
      const label = r.label ?? (refs.length > 1 ? `Person ${i + 1}` : "The main character");
      lines.push(
        /^the product/i.test(label)
          ? `The product must look exactly like <IMAGE_REF_${i}>${/view \d+ of \d+/i.test(label) ? ` (${/view \d+ of \d+/i.exec(label)![0]})` : ""}: same shape, proportions, colours, materials, logo and label.`
          : /^composition guide/i.test(label)
            ? `<IMAGE_REF_${i}> is a ${label}: follow its framing and staging loosely for the opening; compose the opening frame yourself and do not copy this image or its drawing style.`
            : /^storyboard sketch/i.test(label)
              ? `<IMAGE_REF_${i}> is a ${label}. Use it only to understand the staging and the flow; the clip stays photoreal, never in a drawing style.`
              : /^(the location|storyboard)/i.test(label)
                ? `${label}: same place, layout and light as <IMAGE_REF_${i}>.`
                : /from the reviewer/i.test(label) && !/^the (person|woman|man|girl|boy)/i.test(label)
                  ? `<IMAGE_REF_${i}> shows ${label}.`
                  : `${label} must look exactly like <IMAGE_REF_${i}>: same face, hair, body and wardrobe.`,
      );
    }
  }
  if (req.firstFrame) lines.push("Use the first image as the starting frame.");
  if (refs.length && !req.refsInPrompt) lines.push("Use the reference images only as references for the people, the product, the place and the composition. Do not use them as literal frames.");
  return [...(req.firstFrame ? [image(req.firstFrame)] : []), ...refs.map(image), { type: "text", text: lines.join("\n") }];
}

export class GeminiAdapter extends BaseAdapter {
  vendor = "gemini" as const;
  capabilities = { text: true, image: true, video: true };

  private ai() {
    // v1beta: preview models (e.g. gemini-3.1-pro-preview) and Omni video are not served on v1.
    return new GoogleGenAI({ apiKey: readKey("gemini"), apiVersion: "v1beta" });
  }

  protected async rawText(req: TextRequest, model: string): Promise<RawText> {
    const t0 = Date.now();
    let ttftMs: number | undefined;
    const stream = await this.ai().models.generateContentStream({
      model,
      contents: req.prompt,
      config: { systemInstruction: req.system, abortSignal: req.signal },
    });
    let text = "";
    let tokensIn = 0;
    let tokensOut = 0;
    let last: any;
    for await (const chunk of stream) {
      last = chunk;
      if (chunk.text) {
        ttftMs ??= Date.now() - t0;
        text += chunk.text;
      }
      if (chunk.usageMetadata) {
        tokensIn = chunk.usageMetadata.promptTokenCount ?? tokensIn;
        tokensOut = chunk.usageMetadata.candidatesTokenCount ?? tokensOut;
      }
    }
    checkBlocked(last);
    return { text, tokensIn, tokensOut, ttftMs };
  }

  protected async rawStructured(req: StructuredRequest, jsonSchema: unknown, model: string): Promise<RawText> {
    const contents = req.images?.length
      ? [{ role: "user", parts: [...req.images.flatMap((img, i) => [{ text: `Image ${i + 1}${img.label ? `: ${img.label}` : ""}` }, { inlineData: { data: img.bytes.toString("base64"), mimeType: img.mime } }]), { text: req.prompt }] }]
      : req.prompt;
    const res = await this.ai().models.generateContent({
      model,
      contents,
      config: {
        systemInstruction: req.system,
        responseMimeType: "application/json",
        responseJsonSchema: jsonSchema as any,
        abortSignal: req.signal,
      },
    });
    checkBlocked(res);
    return {
      text: res.text ?? "",
      tokensIn: res.usageMetadata?.promptTokenCount ?? 0,
      tokensOut: res.usageMetadata?.candidatesTokenCount ?? 0,
    };
  }

  protected async rawImage(req: ImageRequest, model: string) {
    const refs = req.references ?? [];
    const contents = refs.length
      ? [{ role: "user", parts: [...refs.map((r) => ({ inlineData: { data: r.bytes.toString("base64"), mimeType: r.mime } })), { text: referencePrompt(req.prompt, refs) }] }]
      : req.prompt;
    const res: any = await this.ai().models.generateContent({
      model,
      contents,
      config: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: req.aspectRatio }, abortSignal: req.signal } as any,
    });
    checkBlocked(res);
    // newer image models can return interim "thought" images first; take the last non-thought image
    const parts: any[] = res.candidates?.[0]?.content?.parts ?? [];
    const images = parts.filter((p) => p.inlineData?.data);
    const part = images.filter((p) => !p.thought).at(-1) ?? images.at(-1);
    if (!part) {
      const kinds = parts.map((p) => Object.keys(p).filter((k) => k !== "thoughtSignature").join("+")).join(", ") || "none";
      throw new ProviderError(`Gemini returned no image data (finishReason ${res.candidates?.[0]?.finishReason ?? "?"}, parts: ${kinds})`);
    }
    return { bytes: Buffer.from(part.inlineData.data, "base64"), mime: part.inlineData.mimeType ?? "image/png" };
  }

  /**
   * Gemini Omni Flash (Veo's replacement on the Gemini API) through the Interactions API.
   * generateVideos is Vertex-only for Omni. Delivery "uri" handles videos over 4 MB:
   * create -> poll the file until ACTIVE -> download. Omni makes 3-15 s clips; 9:16 or 16:9.
   */
  protected async rawVideo(req: VideoRequest, model: string) {
    const ai = this.ai();
    const seconds = Math.min(15, Math.max(3, Math.round(req.durationSec)));
    const interaction: any = await ai.interactions.create(
      {
        model,
        input: omniInput(req),
        response_format: { type: "video", delivery: "uri", aspect_ratio: req.aspectRatio === "9:16" ? "9:16" : "16:9", duration: `${seconds}s` },
      } as any,
      { signal: req.signal } as any,
    );
    const out = interaction?.output_video;
    if (!out?.uri && !out?.data) {
      const why = JSON.stringify({ status: interaction?.status, error: interaction?.error, text: interaction?.output_text }).slice(0, 300);
      if (/safety|policy|prohibited|blocked|recitation/i.test(why)) throw new RefusalError(`Gemini declined the video: ${why}`);
      throw new ProviderError(`Gemini returned no video: ${why}`);
    }
    if (out.data) return { bytes: Buffer.from(out.data, "base64"), mime: out.mime_type ?? "video/mp4", seconds };

    const fileId = String(out.uri).match(/files\/([a-zA-Z0-9_-]+)/)?.[1];
    if (!fileId) throw new ProviderError(`Unexpected Gemini video URI: ${String(out.uri).slice(0, 120)}`);
    const name = `files/${fileId}`;
    const deadline = Date.now() + 10 * 60_000;
    for (let delay = 3000; ; delay = Math.min(delay * 1.5, 15_000)) {
      const f: any = await ai.files.get({ name });
      if (f.state === "ACTIVE") break;
      if (f.state === "FAILED") throw new ProviderError("Gemini video file processing failed");
      if (Date.now() > deadline) throw new ProviderError("Gemini video file was not ready after 10 minutes");
      await sleep(delay, req.signal);
    }
    const tmp = path.join(os.tmpdir(), `gemini-video-${Date.now()}-${Math.random().toString(36).slice(2)}.mp4`);
    await ai.files.download({ file: name, downloadPath: tmp });
    const bytes = fs.readFileSync(tmp);
    fs.rmSync(tmp, { force: true });
    return { bytes, mime: "video/mp4", seconds };
  }

  async testConnection() {
    const t0 = Date.now();
    if (this.isMock()) return { ok: true, message: "mock mode: no real call made", latencyMs: 0 };
    try {
      await this.ai().models.get({ model: CHEAP_TEXT_MODEL.gemini! });
      return { ok: true, message: "key accepted (free model lookup)", latencyMs: Date.now() - t0 };
    } catch (e: any) {
      return { ok: false, message: String(e?.message ?? e).slice(0, 200), latencyMs: Date.now() - t0 };
    }
  }
}
