import { mockStructuredObject } from "@/lib/providers/mock";
import { sha } from "./compiler";
import type { Brief, UpstreamOutputs } from "./types";

/**
 * Frozen "golden" upstream outputs for Stage Benchmark (Mode A). Derived deterministically
 * from the brief only, so every vendor is tested on the identical canonical input.
 */
export function goldenUpstream(brief: Brief): UpstreamOutputs {
  const seedBase = sha([brief.product, brief.audience, brief.tone, brief.durationSec]);
  const meta = { brief, seedOverride: seedBase } as any;
  const out: UpstreamOutputs = {};
  for (const stage of ["script", "character", "scene", "actions", "lighting", "camera"] as const) {
    (out as any)[stage] = mockStructuredObject(stage, "golden", { ...meta, upstream: { ...out } }, "");
  }
  return out;
}
