import { guard, ok } from "@/lib/api";
import { getSettings } from "@/lib/settings";
import { hasDemo, seedDemo } from "@/lib/demo";
import { isVendorMock } from "@/lib/providers";
import { VENDORS } from "@/config/models";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Creates demo runs. Refused unless every vendor is mocked, so it can never spend real money. */
export const POST = () =>
  guard(() => {
    if (!getSettings().mockMode && VENDORS.some((v) => !isVendorMock(v)))
      return ok({ error: "Demo data is only created in mock mode. Turn on mock mode in Settings first." }, 409);
    if (hasDemo()) return ok({ ok: true, existing: true });
    return ok({ ok: true, runIds: seedDemo() }, 201);
  });
