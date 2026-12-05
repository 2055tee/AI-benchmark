import { z } from "zod";
import { guard, ok } from "@/lib/api";
import { VENDORS } from "@/config/models";
import { hasKey } from "@/config/env";
import { getAdapter } from "@/lib/providers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Cheapest possible connectivity check: a free model lookup. Never returns key material. */
export const POST = (req: Request) =>
  guard(async () => {
    const { vendor } = z.object({ vendor: z.enum(VENDORS as [string, ...string[]]) }).parse(await req.json());
    const v = vendor as (typeof VENDORS)[number];
    if (!hasKey(v)) return ok({ ok: false, message: "No API key set in .env.local for this vendor", latencyMs: 0 });
    return ok(await getAdapter(v).testConnection());
  });
