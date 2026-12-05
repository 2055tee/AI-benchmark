import { VENDOR_KEY_ENV, type Vendor } from "./models";

/** Server-side only. Never import this from a client component. */
export function readKey(vendor: Vendor): string {
  return (process.env[VENDOR_KEY_ENV[vendor]] ?? "").trim();
}

export function hasKey(vendor: Vendor): boolean {
  return readKey(vendor).length > 0;
}

export function globalMockMode(): boolean {
  const v = (process.env.MOCK_MODE ?? "true").trim().toLowerCase();
  return v !== "false" && v !== "0" && v !== "no";
}

export function monthlyBudgetUsd(): number {
  const n = Number(process.env.MONTHLY_BUDGET_USD ?? "20");
  return Number.isFinite(n) && n > 0 ? n : 20;
}

export function mockLatencyCapMs(): number | undefined {
  const n = Number(process.env.MOCK_LATENCY_MS);
  return Number.isFinite(n) && n >= 0 && process.env.MOCK_LATENCY_MS !== undefined && process.env.MOCK_LATENCY_MS !== ""
    ? n
    : undefined;
}

/** Remove any configured secret values / key-looking strings from text before logging. */
export function redact(text: string): string {
  let out = text;
  for (const v of Object.values(VENDOR_KEY_ENV)) {
    const secret = (process.env[v] ?? "").trim();
    if (secret.length >= 6) out = out.split(secret).join("[REDACTED]");
  }
  return out
    .replace(/sk-[A-Za-z0-9_\-]{12,}/g, "[REDACTED]")
    .replace(/AIza[0-9A-Za-z_\-]{20,}/g, "[REDACTED]")
    .replace(/Bearer\s+[A-Za-z0-9._\-]{12,}/gi, "Bearer [REDACTED]");
}
