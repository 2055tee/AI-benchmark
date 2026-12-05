import { VENDORS, type Vendor } from "@/config/models";
import { hasKey } from "@/config/env";
import { getSettings } from "@/lib/settings";
import type { ProviderAdapter } from "./types";
import { OpenAIAdapter } from "./openai";
import { AnthropicAdapter } from "./anthropic";
import { GeminiAdapter } from "./gemini";
import { ByteDanceAdapter } from "./bytedance";
import type { BaseAdapter } from "./base";

/**
 * A vendor is mocked when global mock mode is on OR its key is missing.
 * ADPIPE_FORCE_MOCK=1 (seed script) always mocks; ADPIPE_FORCE_REAL=1 (smoke script) never mocks a vendor that has a key.
 */
export function isVendorMock(vendor: Vendor): boolean {
  if (process.env.ADPIPE_FORCE_MOCK === "1") return true;
  if (!hasKey(vendor)) return true;
  if (process.env.ADPIPE_FORCE_REAL === "1") return false;
  return getSettings().mockMode;
}

const cache: Partial<Record<Vendor, BaseAdapter>> = {};

export function getAdapter(vendor: Vendor): ProviderAdapter {
  if (!cache[vendor]) {
    const opts = { mockResolver: () => isVendorMock(vendor) };
    cache[vendor] =
      vendor === "openai" ? new OpenAIAdapter(opts)
      : vendor === "anthropic" ? new AnthropicAdapter(opts)
      : vendor === "bytedance" ? new ByteDanceAdapter(opts)
      : new GeminiAdapter(opts);
  }
  return cache[vendor]!;
}

export function keyStatuses(): { vendor: Vendor; present: boolean; mocked: boolean }[] {
  return VENDORS.map((vendor) => ({ vendor, present: hasKey(vendor), mocked: isVendorMock(vendor) }));
}
