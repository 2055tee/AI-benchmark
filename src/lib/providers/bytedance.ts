import { readKey } from "@/config/env";
import { MODELS } from "@/config/models";
import { BaseAdapter, referencePrompt, sleep } from "./base";
import {
  ProviderError,
  RefusalError,
  UnsupportedError,
  type ImageRequest,
  type RawText,
  type TextRequest,
  type StructuredRequest,
  type VideoImage,
  type VideoRequest,
} from "./types";

/**
 * ByteDance through BytePlus ModelArk (international region). Raw fetch, no SDK.
 * Images: Seedream (POST /images/generations, up to 10 reference images).
 * Video: Seedance (POST /contents/generations/tasks, then poll GET .../tasks/{id}).
 * Docs: https://ai.byteplus.com/ark/region:ap-southeast-1/docs/image-generation-api
 *       https://ai.byteplus.com/ark/region:ap-southeast-1/docs/create-video-generation-task-api
 */
const BASE = (process.env.BYTEPLUS_BASE_URL ?? "https://ark.ap-southeast.bytepluses.com/api/v3").replace(/\/$/, "");

/** Seedream 5.5 sizes: about 2.4 MP each, inside the $0.020 price tier (up to ~2.6 MP). */
const IMAGE_SIZE: Record<string, string> = { "16:9": "2048x1152", "9:16": "1152x2048", "1:1": "1536x1536" };
const MAX_IMAGE_REFS = 10;
const SENSITIVE = /sensitive|risk|policy|moderation|unsafe|violat/i;

const dataUri = (img: VideoImage) => `data:${img.mime.toLowerCase()};base64,${img.bytes.toString("base64")}`;

export class ByteDanceAdapter extends BaseAdapter {
  vendor = "bytedance" as const;
  capabilities = { text: false, image: true, video: true };

  private async call(method: "GET" | "POST", path: string, body?: unknown, signal?: AbortSignal): Promise<any> {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: { Authorization: `Bearer ${readKey("bytedance")}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    if (!res.ok || json?.error) {
      const err = json?.error ?? {};
      const msg = `ByteDance ${res.status}${err.code ? ` ${err.code}` : ""}: ${String(err.message ?? text).slice(0, 300)}`;
      if (SENSITIVE.test(`${err.code ?? ""} ${err.message ?? ""}`)) throw new RefusalError(msg);
      throw new ProviderError(msg, res.status, res.status === 429 || res.status >= 500);
    }
    return json;
  }

  protected async rawText(_req: TextRequest): Promise<RawText> {
    throw new UnsupportedError("ByteDance is used for image and video only");
  }
  protected async rawStructured(_req: StructuredRequest): Promise<RawText> {
    throw new UnsupportedError("ByteDance is used for image and video only");
  }

  /** Seedream: one image per request, reference images as data URIs, base64 response. */
  protected async rawImage(req: ImageRequest, model: string) {
    const refs = (req.references ?? []).slice(0, MAX_IMAGE_REFS);
    const json = await this.call(
      "POST",
      "/images/generations",
      {
        model,
        prompt: referencePrompt(req.prompt, refs),
        ...(refs.length ? { image: refs.length === 1 ? dataUri(refs[0]) : refs.map(dataUri) } : {}),
        size: IMAGE_SIZE[req.aspectRatio] ?? IMAGE_SIZE["16:9"],
        response_format: "b64_json",
        output_format: "png",
        watermark: false,
      },
      req.signal,
    );
    const item = json?.data?.[0];
    if (item?.error) {
      const msg = `Seedream: ${item.error.code ?? ""} ${item.error.message ?? ""}`.trim();
      if (SENSITIVE.test(msg)) throw new RefusalError(msg);
      throw new ProviderError(msg);
    }
    if (!item?.b64_json) throw new ProviderError("Seedream returned no image data");
    return { bytes: Buffer.from(item.b64_json, "base64"), mime: "image/png" };
  }

  /**
   * Seedance: create a task, poll until it finishes, download the video (the URL is valid 24 h).
   * A first frame and reference images cannot be combined in one request, so the shot's keyframe
   * (which already shows the cast, product and set) is used as the first frame when there is one.
   * With a first frame the ratio must be "adaptive" (it follows the image).
   */
  protected async rawVideo(req: VideoRequest, model: string) {
    const min = MODELS.bytedance.video?.pricing.minClipSec ?? 4;
    const seconds = Math.min(30, Math.max(min, Math.round(req.durationSec)));
    const content: any[] = [{ type: "text", text: req.prompt }];
    if (req.firstFrame) content.push({ type: "image_url", image_url: { url: dataUri(req.firstFrame) }, role: "first_frame" });
    else for (const r of (req.references ?? []).slice(0, 9)) content.push({ type: "image_url", image_url: { url: dataUri(r) }, role: "reference_image" });
    const created = await this.call(
      "POST",
      "/contents/generations/tasks",
      {
        model,
        content,
        resolution: "720p",
        ratio: req.firstFrame ? "adaptive" : req.aspectRatio === "9:16" ? "9:16" : req.aspectRatio === "1:1" ? "1:1" : "16:9",
        duration: seconds,
        generate_audio: true,
        watermark: false,
      },
      req.signal,
    );
    const id = created?.id;
    if (!id) throw new ProviderError("Seedance returned no task id");

    const deadline = Date.now() + 20 * 60_000;
    let task: any;
    for (let delay = 5000; ; delay = Math.min(delay * 1.4, 20_000)) {
      await sleep(delay, req.signal);
      task = await this.call("GET", `/contents/generations/tasks/${encodeURIComponent(id)}`, undefined, req.signal);
      if (task?.status === "succeeded") break;
      if (["failed", "cancelled", "expired"].includes(task?.status)) {
        const msg = `Seedance task ${task.status}: ${task.error?.code ?? ""} ${task.error?.message ?? ""}`.trim();
        if (SENSITIVE.test(msg)) throw new RefusalError(msg);
        throw new ProviderError(msg);
      }
      if (Date.now() > deadline) throw new ProviderError(`Seedance task ${id} not finished after 20 minutes`);
    }
    const url = task?.content?.video_url;
    if (!url) throw new ProviderError("Seedance returned no video URL");
    const dl = await fetch(url, { signal: req.signal });
    if (!dl.ok) throw new ProviderError(`Seedance video download failed: HTTP ${dl.status}`, dl.status, dl.status >= 500);
    const bytes = Buffer.from(await dl.arrayBuffer());
    return { bytes, mime: "video/mp4", seconds: Number(task?.duration) || seconds };
  }

  /** No free model-lookup endpoint is documented, so this only checks that a key is configured. */
  async testConnection() {
    if (this.isMock()) return { ok: true, message: "mock mode: no real call made", latencyMs: 0 };
    return readKey("bytedance")
      ? { ok: true, message: "key present (not verified: ModelArk has no free check call; run npm run smoke -- --media)", latencyMs: 0 }
      : { ok: false, message: "ARK_API_KEY is not set", latencyMs: 0 };
  }
}
