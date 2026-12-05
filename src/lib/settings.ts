import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { settings as settingsTable } from "@/lib/db/schema";
import { globalMockMode, monthlyBudgetUsd } from "@/config/env";

export interface RuntimeSettings {
  mockMode: boolean;
  monthlyBudgetUsd: number;
  concurrency: number;
}

function getRaw(key: string): string | undefined {
  const row = getDb().select().from(settingsTable).where(eq(settingsTable.key, key)).get();
  return row?.value;
}

export function setSetting(key: string, value: string) {
  getDb()
    .insert(settingsTable)
    .values({ key, value })
    .onConflictDoUpdate({ target: settingsTable.key, set: { value } })
    .run();
}

export function getSettings(): RuntimeSettings {
  const mock = getRaw("mockMode");
  const budget = Number(getRaw("monthlyBudgetUsd"));
  const conc = Number(getRaw("concurrency"));
  return {
    mockMode: mock === undefined ? globalMockMode() : mock === "true",
    monthlyBudgetUsd: Number.isFinite(budget) && budget > 0 ? budget : monthlyBudgetUsd(),
    concurrency: Number.isFinite(conc) && conc >= 1 ? Math.min(8, Math.floor(conc)) : 3,
  };
}
