import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { STAGE_ORDER } from "@/config/capabilities";
import { ensureBooted } from "@/lib/boot";
import { waitForRuns } from "@/lib/demo";
import { compileStagePrompts } from "@/lib/pipeline/compiler";
import { EMPTY_DIRECTION, directionBlock, effectiveMode } from "@/lib/pipeline/direction";
import { goldenUpstream } from "@/lib/pipeline/golden";
import { planPipelines } from "@/lib/pipeline/planner";
import { getStyle } from "@/lib/pipeline/prompts";
import { runNodes, runSnapshot } from "@/lib/pipeline/repo";
import { createBrief, createRun, getBrief, planRun, rerunWithCurrentPrompts } from "@/lib/pipeline/service";
import { STAGES } from "@/lib/pipeline/stages";
import { briefSchema } from "@/lib/schemas";
import type { CreativeDirection, PipelineSpec } from "@/lib/pipeline/types";

const all = (v: "openai" | "gemini"): PipelineSpec => ({ ...Object.fromEntries(STAGE_ORDER.map((s) => [s, v])), video: "gemini" }) as PipelineSpec;
const dir: CreativeDirection = {
  ...EMPTY_DIRECTION,
  hero: "Mali, 34, short grey hair, a night-shift nurse who runs at dawn.",
  storyboard: "Shot 1 (4s): laces tied in a dim hallway. Shot 2 (4s): first stride into the rain. Shot 3 (4s): shoe close-up, sunrise.",
  lighting: "Cold blue at the start, warm gold by the last shot.",
};

const brief = (direction: CreativeDirection) =>
  createBrief(briefSchema.parse({ name: "Directed test", product: "AeroStride 9", audience: "runners", direction }) as any);

// own data dir, so this file can run in parallel with integration.test.ts
process.env.DATA_DIR = ".test-data-direction";

beforeAll(() => {
  fs.rmSync(path.resolve(process.cwd(), ".test-data-direction"), { recursive: true, force: true });
  ensureBooted();
});

describe("creative direction in prompts", () => {
  it("creative mode prompts never contain the direction; directed prompts contain only the stage's fields", () => {
    const b = { ...getBrief(brief(dir).id)!, direction: dir };
    const { style } = getStyle();
    const up = goldenUpstream(b);
    for (const stage of STAGE_ORDER) {
      const tpl = STAGES[stage].defaultTemplate;
      const creative = compileStagePrompts(stage, tpl, b, style, up, "creative").map((p) => p.text).join("\n");
      const directed = compileStagePrompts(stage, tpl, b, style, up, "directed").map((p) => p.text).join("\n");
      expect(creative).not.toContain("CREATIVE DIRECTION");
      if (directionBlock(stage, dir)) expect(directed).toContain("CREATIVE DIRECTION");
      else expect(directed).toBe(creative); // media stages get direction only through upstream outputs
    }
    const character = compileStagePrompts("character", STAGES.character.defaultTemplate, b, style, up, "directed")[0].text;
    expect(character).toContain("Mali, 34");
    expect(character).not.toContain("Cold blue");
    const lighting = compileStagePrompts("lighting", STAGES.lighting.defaultTemplate, b, style, up, "directed")[0].text;
    expect(lighting).toContain("Cold blue");
  });

  it("a {{direction}} placeholder places the block inside the template", () => {
    const b = { ...getBrief(brief(dir).id)!, direction: dir };
    const tpl = "Before\n{{direction}}\nAfter";
    const t = compileStagePrompts("lighting", tpl, b, getStyle().style, {}, "directed")[0].text;
    expect(t.startsWith("Before\nCREATIVE DIRECTION")).toBe(true);
    expect(t.endsWith("After")).toBe(true);
    expect(compileStagePrompts("lighting", tpl, b, getStyle().style, {}, "creative")[0].text).toBe("Before\n\nAfter");
  });
});

describe("planning directed runs", () => {
  const ctx = { promptVersions: Object.fromEntries(STAGE_ORDER.map((s) => [s, 1])), styleVersion: 1, briefHash: "b1" };

  it("creative keys are unchanged, and a stage with no direction shares the creative node", () => {
    const only = { ...EMPTY_DIRECTION, lighting: "warm" };
    const c = planPipelines([all("openai")], ctx);
    const d = planPipelines([all("openai"), all("openai")], { ...ctx, modes: ["creative", "directed"], direction: only });
    // script..actions get no direction -> shared; lighting is directed -> new node, and everything downstream of it
    for (const s of ["script", "character", "scene", "actions"] as const) expect(d.pipelines[1].nodeKeys[s]).toBe(c.pipelines[0].nodeKeys[s]);
    for (const s of ["lighting", "camera", "keyframes", "video"] as const) expect(d.pipelines[1].nodeKeys[s]).not.toBe(d.pipelines[0].nodeKeys[s]);
    expect(d.pipelines[0].nodeKeys).toEqual(c.pipelines[0].nodeKeys);
    expect(d.pipelines[1].label).toMatch(/· directed$/);
    expect(effectiveMode("script", "directed", only)).toBe("creative");
  });

  it("refuses directed mode when the brief has no direction", () => {
    const b = brief(EMPTY_DIRECTION);
    expect(() => planRun({ kind: "pipeline", briefId: b.id, specs: [all("gemini")], mode: "directed" })).toThrow(/Creative direction/);
  });

  it("'both' runs each pipeline twice, executes directed prompts, and a re-run keeps the modes", async () => {
    const b = brief(dir);
    const { runId, plan } = createRun({ kind: "pipeline", briefId: b.id, specs: [all("gemini")], mode: "both", runCapUsd: 50 });
    expect(plan.pipelines.map((p) => p.mode)).toEqual(["creative", "directed"]);
    await waitForRuns([runId], 60000);
    const snap = runSnapshot(runId)!;
    expect(snap.pipelines.map((p) => p.mode)).toEqual(["creative", "directed"]);
    const nodes = runNodes(runId);
    expect(nodes.every((n) => n.status === "success")).toBe(true);
    const dirScript = nodes.find((n) => n.stage === "script" && n.mode === "directed")!;
    expect(dirScript.prompts).toContain("Shot 1 (4s): laces tied");
    expect(nodes.find((n) => n.stage === "script" && n.mode === "creative")!.prompts).not.toContain("CREATIVE DIRECTION");

    const re = rerunWithCurrentPrompts(runId);
    await waitForRuns([re.runId], 60000);
    expect(runSnapshot(re.runId)!.pipelines.map((p) => p.mode)).toEqual(["creative", "directed"]);
    expect(runNodes(re.runId).every((n) => n.status === "reused")).toBe(true);
  });
});
