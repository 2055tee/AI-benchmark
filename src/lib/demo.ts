import { getDb } from "@/lib/db/client";
import { runs } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { ensureBooted } from "@/lib/boot";
import { createRun, listBriefs } from "@/lib/pipeline/service";
import { getRun } from "@/lib/pipeline/repo";
import type { PipelineSpec } from "@/lib/pipeline/types";

export function hasDemo(): boolean {
  return !!getDb().select({ id: runs.id }).from(runs).where(eq(runs.isDemo, 1)).limit(1).get();
}

const allOf = (v: "openai" | "gemini"): PipelineSpec => ({
  script: v, character: v, characterImage: v, scene: v, actions: v, lighting: v, camera: v, keyframes: v, video: "gemini",
});
const claudeText = (media: "openai" | "gemini"): PipelineSpec => ({
  script: "anthropic", character: "anthropic", characterImage: media, scene: "anthropic", actions: "anthropic",
  lighting: "anthropic", camera: "anthropic", keyframes: media, video: "gemini",
});

/** Creates a demo pipeline run (4 pipelines) and a demo Stage Benchmark. Mock mode only. */
export function seedDemo(): string[] {
  ensureBooted();
  const brief = listBriefs()[0];
  const a = createRun({
    kind: "pipeline",
    name: "Demo: sneaker launch · 4 pipelines",
    briefId: brief.id,
    specs: [allOf("openai"), allOf("gemini"), claudeText("openai"), claudeText("gemini")],
    runCapUsd: 50,
    isDemo: true,
  });
  const b = createRun({ kind: "stage", name: "Demo: script stage · sneaker launch", briefId: brief.id, stage: "script", vendors: ["openai", "anthropic", "gemini"], runCapUsd: 50, isDemo: true });
  return [a.runId, b.runId];
}

export async function waitForRuns(ids: string[], timeoutMs = 120_000): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    const open = ids.filter((id) => {
      const s = getRun(id)?.status;
      return s === "running" || s === "planned";
    });
    if (!open.length) return;
    if (Date.now() - t0 > timeoutMs) throw new Error("Timed out waiting for demo runs");
    await new Promise((r) => setTimeout(r, 300));
  }
}
