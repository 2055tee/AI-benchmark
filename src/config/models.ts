/**
 * SINGLE SOURCE OF TRUTH for model IDs, pricing and capabilities.
 * !! Verify every model ID and price against the vendor docs before spending real money. !!
 *   OpenAI:    https://platform.openai.com/docs/models
 *   Anthropic: https://docs.anthropic.com/en/docs/about-claude/models
 *   Gemini:    https://ai.google.dev/gemini-api/docs/models
 * Prices are USD and approximate. No model names are hardcoded anywhere else in the app.
 */
export type Vendor = "openai" | "anthropic" | "gemini" | "bytedance";
export type Modality = "text" | "image" | "video";

export const VENDORS: Vendor[] = ["openai", "anthropic", "gemini", "bytedance"];
export const VENDOR_LABEL: Record<Vendor, string> = { openai: "OpenAI", anthropic: "Claude", gemini: "Gemini", bytedance: "ByteDance" };
export const VENDOR_SHORT: Record<Vendor, string> = { openai: "OpenAI", anthropic: "Claude", gemini: "Gemini", bytedance: "ByteDance" };
export const VENDOR_KEY_ENV: Record<Vendor, string> = {
  openai: "OPENAI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  gemini: "GEMINI_API_KEY",
  bytedance: "ARK_API_KEY", // BytePlus ModelArk
};

export type TextPricing = { inPerMTok: number; outPerMTok: number };
/** perInputImage: extra charge per reference image sent with the request (Seedream charges for them). */
export type ImagePricing = { perImage: number; perInputImage?: number };
/** minClipSec: the shortest clip the model makes; shorter shots are made (and billed) at this length. */
export type VideoPricing = { perSecond: number; minClipSec?: number; maxClipSec?: number };

export interface ModelSpec<P> {
  id: string;
  label: string;
  pricing: P;
}

export interface VendorModels {
  text?: ModelSpec<TextPricing>;
  image?: ModelSpec<ImagePricing>;
  video?: ModelSpec<VideoPricing>;
}

export const MODELS: Record<Vendor, VendorModels> = {
  openai: {
    text: { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", pricing: { inPerMTok: 2, outPerMTok: 10 } },
    // Image output is token-priced ($30/M tokens); perImage is a rough estimate.
    image: { id: "gpt-image-2.6-sunburst", label: "GPT Image 2.6", pricing: { perImage: 0.1 } },
    // No video: the Sora API was shut down on 2026-09-24.
  },
  anthropic: {
    text: { id: "claude-opus-5-5", label: "Claude Opus 5.5", pricing: { inPerMTok: 4, outPerMTok: 20 } },
    // Anthropic has no image or video generation models.
  },
  gemini: {
    // Gemini 2.5 models are refused for new API users (checked 2026-11-28); Google suggests 3.1 Pro.
    text: { id: "gemini-3.1-pro-preview", label: "Gemini 3.1 Pro", pricing: { inPerMTok: 2, outPerMTok: 12 } },
    // Nano Banana 2.1 at 1K resolution.
    image: { id: "gemini-nano-banana-2.1", label: "Nano Banana 2.1", pricing: { perImage: 0.034 } },
    // Veo was shut down on the Gemini API on 2026-10-22. Gemini Omni Flash replaces it:
    // 3-10 s clips, billed by output tokens (5,792 tokens/s of 720p at $17.50/M), about $0.10/s.
    video: { id: "gemini-omni-1.2-flash", label: "Gemini Omni 1.2 Flash", pricing: { perSecond: 0.1, minClipSec: 3, maxClipSec: 15 } },
  },
  // ByteDance through BytePlus ModelArk (prices checked 2026-11-28 on the ModelArk pricing page).
  bytedance: {
    // Seedream 5.5: $0.020 per output image up to ~2.6 MP, plus $0.008 per reference image.
    image: { id: "dola-seedream-5-5-261028", label: "Seedream 5.5", pricing: { perImage: 0.02, perInputImage: 0.008 } },
    // Seedance 2.5 Flash, 720p with audio: $7.0 per 1M tokens, tokens = seconds x 1280 x 720 x 24 / 1024
    // = 21,600 per second, about $0.151/s. Clips are 4-30 s.
    video: { id: "dreamina-seedance-2-5-flash-261115", label: "Seedance 2.5 Flash", pricing: { perSecond: 0.1512, minClipSec: 4, maxClipSec: 30 } },
  },
};

/** Cheapest text model per vendor, used by "Test connection" and the smoke script. */
/** Vendors without a text model (ByteDance here) have no entry. */
export const CHEAP_TEXT_MODEL: Partial<Record<Vendor, string>> = {
  openai: "gpt-6.2-sol",
  anthropic: "claude-haiku-5-5",
  gemini: "gemini-3.1-flash-lite",
};

/** Simulated latency (ms) range for mock mode. Override with MOCK_LATENCY_MS. */
export const MOCK_LATENCY = { text: [250, 900], image: [500, 1400], video: [1200, 2500] } as const;

export function getModel(vendor: Vendor, modality: Modality) {
  return MODELS[vendor][modality];
}
