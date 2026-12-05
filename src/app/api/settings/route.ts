import { z } from "zod";
import { guard, ok } from "@/lib/api";
import { CAPABILITY_MATRIX } from "@/config/capabilities";
import { MODELS, VENDORS, VENDOR_LABEL, VENDOR_KEY_ENV } from "@/config/models";
import { findFfmpeg } from "@/lib/media";
import { keyStatuses } from "@/lib/providers";
import { monthlyRealSpend, monthlySimulatedSpend } from "@/lib/pipeline/repo";
import { getSettings, setSetting } from "@/lib/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function view() {
  const s = getSettings();
  return {
    // Only presence is ever reported. Key values never leave the server.
    keys: keyStatuses().map((k) => ({ ...k, label: VENDOR_LABEL[k.vendor], env: VENDOR_KEY_ENV[k.vendor] })),
    mockMode: s.mockMode,
    monthlyBudgetUsd: s.monthlyBudgetUsd,
    concurrency: s.concurrency,
    spend: { realUsd: monthlyRealSpend(), simulatedUsd: monthlySimulatedSpend() },
    ffmpeg: !!findFfmpeg(),
    models: VENDORS.map((v) => ({ vendor: v, label: VENDOR_LABEL[v], ...MODELS[v] })),
    matrix: CAPABILITY_MATRIX,
  };
}

export const GET = () => guard(() => ok(view()));

const schema = z.object({
  mockMode: z.boolean().optional(),
  monthlyBudgetUsd: z.coerce.number().min(0.01).max(100000).optional(),
  concurrency: z.coerce.number().int().min(1).max(8).optional(),
});

export const PUT = (req: Request) =>
  guard(async () => {
    const b = schema.parse(await req.json());
    if (b.mockMode !== undefined) setSetting("mockMode", String(b.mockMode));
    if (b.monthlyBudgetUsd !== undefined) setSetting("monthlyBudgetUsd", String(b.monthlyBudgetUsd));
    if (b.concurrency !== undefined) setSetting("concurrency", String(b.concurrency));
    return ok(view());
  });
