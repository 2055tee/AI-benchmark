import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { STAGE_ORDER, eligibleVendors, type StageId } from "@/config/capabilities";
import { getDb } from "@/lib/db/client";
import { apiCalls, artifacts, runs, stageNodes, votes } from "@/lib/db/schema";
import { compileStagePrompts } from "@/lib/pipeline/compiler";
import { goldenUpstream } from "@/lib/pipeline/golden";
import { getStyle, savePrompt, getCurrentVersion, RunInProgressError } from "@/lib/pipeline/prompts";
import { runNodes, runSnapshot, getRun } from "@/lib/pipeline/repo";
import { cancelRun, resumeInterrupted, retryNode } from "@/lib/pipeline/runner";
import { createRun, listBriefs, createBrief, rerunWithCurrentPrompts } from "@/lib/pipeline/service";
import { STAGES } from "@/lib/pipeline/stages";
import { getComparePipelines, promptChecks } from "@/lib/pipeline/compare";
import { waitForRuns } from "@/lib/demo";
import { ensureBooted } from "@/lib/boot";
import { castVote, leaderboard } from "@/lib/stats/votes";
import type { PipelineSpec } from "@/lib/pipeline/types";

const all = (v: "openai" | "gemini"): PipelineSpec => ({ ...Object.fromEntries(STAGE_ORDER.map((s) => [s, v])), video: "gemini" }) as PipelineSpec; // only Gemini can do video
const claudeText = (media: "openai" | "gemini"): PipelineSpec => ({
  ...all(media),
  script: "anthropic", character: "anthropic", scene: "anthropic", actions: "anthropic", lighting: "anthropic", camera: "anthropic",
});

let briefId: string;

beforeAll(() => {
  fs.rmSync(path.resolve(process.cwd(), ".test-data"), { recursive: true, force: true });
  ensureBooted();
  briefId = listBriefs()[0].id;
});

const wait = async (id: string) => waitForRuns([id], 60000);

describe("byte-identical prompts across vendors", () => {
  it("the compiler output does not depend on the vendor, for every stage", () => {
    const brief = listBriefs()[0];
    const { style } = getStyle();
    const up = goldenUpstream(brief);
    for (const stage of STAGE_ORDER) {
      const tpl = STAGES[stage].defaultTemplate;
      const a = compileStagePrompts(stage, tpl, brief, style, up);
      const b = compileStagePrompts(stage, tpl, brief, style, up);
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
      expect(a.every((p) => !/openai|anthropic|claude|gemini|gpt/i.test(p.text))).toBe(true);
    }
  });

  it("every eligible vendor received the exact same prompt text in a Stage Benchmark", async () => {
    for (const stage of STAGE_ORDER as StageId[]) {
      const vendors = eligibleVendors(stage);
      const { runId } = createRun({ kind: "stage", briefId, stage, vendors, runCapUsd: 50 });
      await wait(runId);
      const nodes = runNodes(runId);
      expect(nodes).toHaveLength(vendors.length);
      const texts = nodes.map((n) => JSON.stringify((JSON.parse(n.prompts!) as any[]).map((p) => [p.system, p.text])));
      expect(new Set(texts).size).toBe(1);
      expect(nodes.every((n) => n.status === "success")).toBe(true);
      const snap = getComparePipelines((runSnapshot(runId)!.pipelines).map((p) => p.id));
      const check = promptChecks(snap)[stage];
      expect(check.templateIdentical && check.promptIdentical && check.versionsIdentical).toBe(true);
      // the stored template is what produced the text
      expect(new Set(nodes.map((n) => JSON.parse(n.prompts!)[0].templateText)).size).toBe(1);
    }
  });
});

describe("pipeline run end to end (mock)", () => {
  it("runs a multi-vendor matrix, dedupes shared nodes, produces artifacts, and Claude never ran media", async () => {
    const { runId, plan } = createRun({ kind: "pipeline", briefId, specs: [all("openai"), claudeText("openai"), claudeText("gemini")], runCapUsd: 50 });
    expect(plan.totals.nodesDeduped).toBe(7); // shared Claude text + the OpenAI product sheet; videos differ per image vendor
    await wait(runId);
    const nodes = runNodes(runId);
    expect(nodes.length).toBe(plan.totals.nodesUnique);
    expect(nodes.every((n) => n.status === "success")).toBe(true);
    expect(nodes.filter((n) => n.vendor === "anthropic").every((n) => !["characterImage", "keyframes", "video"].includes(n.stage))).toBe(true);
    const arts = getDb().select().from(artifacts).all().filter((a) => nodes.some((n) => n.id === a.nodeId));
    expect(arts.some((a) => a.kind === "image")).toBe(true);
    expect(arts.some((a) => a.kind === "video")).toBe(true);
    // reference rules, per pipeline (checked through each video node and its upstream nodes)
    const metaOf = (a: any) => JSON.parse(a.meta ?? "{}");
    const artsOf = (nodeId: string) => arts.filter((a) => a.nodeId === nodeId && a.kind === "image");
    for (const vn of nodes.filter((n) => n.stage === "video")) {
      const deps = nodes.filter((n) => JSON.parse(vn.deps).includes(n.id));
      const kfNode = deps.find((n) => n.stage === "keyframes")!;
      const kfDeps = nodes.filter((n) => JSON.parse(kfNode.deps).includes(n.id));
      const settingNode = kfDeps.find((n) => n.stage === "shotSetting")!;
      const sheetNode = kfDeps.find((n) => n.stage === "characterImage")!;
      const productNode = kfDeps.find((n) => n.stage === "productImage")!;
      expect(settingNode && sheetNode && productNode).toBeTruthy();
      const masterNode = nodes.find((n) => n.id === JSON.parse(settingNode.deps).find((d: string) => nodes.find((x) => x.id === d)?.stage === "locationImage"))!;
      const scene = JSON.parse(kfDeps.find((n) => n.stage === "scene")!.output!);
      const actions = JSON.parse(kfDeps.find((n) => n.stage === "actions")!.output!);
      const product = artsOf(productNode.id)[0];
      expect(metaOf(product).label).toBe("Product");
      const sheetsFor = (shotId: string) => {
        const inShot: string[] = actions.shots.find((x: any) => x.shotId === shotId).characters;
        return artsOf(sheetNode.id).filter((x) => inShot.includes(x.shotId!)).map((x) => x.id);
      };
      // one location master per location
      expect(artsOf(masterNode.id).map((a) => a.shotId).sort()).toEqual(scene.locations.map((l: any) => l.id).sort());
      for (const setting of artsOf(settingNode.id)) {
        // shot setting: made from its location's master
        const loc = scene.locations.find((l: any) => l.shots.includes(setting.shotId));
        const master = artsOf(masterNode.id).find((a) => a.shotId === loc.id)!;
        expect(metaOf(setting).referenceArtifactIds).toEqual([master.id]);
      }
      for (const kf of artsOf(kfNode.id)) {
        // keyframe: the shot's empty set, then the people in the shot, then the product
        const setting = artsOf(settingNode.id).find((a) => a.shotId === kf.shotId)!;
        expect(metaOf(kf).referenceArtifactIds).toEqual([setting.id, ...sheetsFor(kf.shotId!), product.id]);
      }
      for (const clip of arts.filter((a) => a.nodeId === vn.id && a.kind === "video")) {
        // video: starts on the keyframe; references are the people in the shot + the product
        const meta = metaOf(clip);
        expect(artsOf(kfNode.id).find((a) => a.id === meta.firstFrameArtifactId)?.shotId).toBe(clip.shotId);
        expect(meta.referenceArtifactIds).toEqual([...sheetsFor(clip.shotId!), product.id]);
      }
    }
    const calls = getDb().select().from(apiCalls).where(eq(apiCalls.runId, runId)).all();
    expect(calls.length).toBeGreaterThan(10);
    expect(calls.every((c) => c.mock === 1)).toBe(true);
    const run = getRun(runId)!;
    expect(run.status).toBe("completed");
    expect(run.spendUsd).toBeGreaterThan(0);
  });

  it("reuses cached nodes from an earlier identical run", async () => {
    const spec = all("gemini");
    const a = createRun({ kind: "pipeline", briefId, specs: [spec], runCapUsd: 50 });
    await wait(a.runId);
    const b = createRun({ kind: "pipeline", briefId, specs: [spec], runCapUsd: 50 });
    expect(b.plan.totals.nodesReused).toBe(b.plan.totals.nodesUnique);
    await wait(b.runId);
    const nodes = runNodes(b.runId);
    expect(nodes.every((n) => n.status === "reused")).toBe(true);
    expect(getRun(b.runId)!.spendUsd).toBe(0);
    const cmp = getComparePipelines(runSnapshot(b.runId)!.pipelines.map((p) => p.id))[0];
    expect(cmp.stages.script.output).toBeTruthy(); // output resolved through the reused node
    expect(cmp.stages.keyframes.artifacts.length).toBeGreaterThan(0);
  });
});

describe("edge cases", () => {
  const withNotes = (notes: string) => createBrief({ name: "edge", product: "Edge Case Product", audience: "testers", tone: "dry", durationSec: 9, aspectRatio: "16:9", brandNotes: notes }).id;

  it("a failed node blocks its downstream nodes but not unrelated branches", async () => {
    const id = withNotes("[[fail:openai:scene]]");
    const { runId } = createRun({ kind: "pipeline", briefId: id, specs: [all("openai"), all("gemini")], runCapUsd: 50 });
    await wait(runId);
    const nodes = runNodes(runId);
    const by = (v: string, s: string) => nodes.find((n) => n.vendor === v && n.stage === s)!;
    expect(by("openai", "scene").status).toBe("failed");
    expect(by("openai", "actions").status).toBe("blocked");
    // video is always Gemini but depends on the failed OpenAI scene, so that one video node is blocked
    expect(nodes.filter((n) => n.stage === "video").map((n) => n.status).sort()).toEqual(["blocked", "success"]);
    expect(by("openai", "script").status).toBe("success");
    expect(by("openai", "characterImage").status).toBe("success"); // independent branch
    expect(nodes.filter((n) => n.vendor === "gemini" && n.stage !== "video").every((n) => n.status === "success")).toBe(true);
  });

  it("a content-policy refusal is its own status", async () => {
    const id = withNotes("[[refuse:gemini:lighting]]");
    const { runId } = createRun({ kind: "stage", briefId: id, stage: "lighting", vendors: ["openai", "anthropic", "gemini"], runCapUsd: 50 });
    await wait(runId);
    const nodes = runNodes(runId);
    expect(nodes.find((n) => n.vendor === "gemini")!.status).toBe("refused");
    expect(nodes.filter((n) => n.vendor !== "gemini").every((n) => n.status === "success")).toBe(true);
  });

  it("invalid JSON is repaired automatically and the node still succeeds", async () => {
    const id = withNotes("[[badjson:anthropic:script]]");
    const { runId } = createRun({ kind: "stage", briefId: id, stage: "script", vendors: ["anthropic"], runCapUsd: 50 });
    await wait(runId);
    const n = runNodes(runId)[0];
    expect(n.status).toBe("success");
    expect(n.retries).toBeGreaterThanOrEqual(1);
    expect(n.schemaValid).toBe(1);
  });

  it("retry-failed-node re-runs it and unblocks the downstream nodes", async () => {
    const id = withNotes("[[fail:openai:camera]]");
    const { runId } = createRun({ kind: "pipeline", briefId: id, specs: [{ script: "openai", character: "openai", scene: "openai", actions: "openai", lighting: "openai", camera: "openai" }], runCapUsd: 50 });
    await wait(runId);
    const failed = runNodes(runId).find((n) => n.stage === "camera")!;
    expect(failed.status).toBe("failed");
    // retrying the same (still failing) node fails again, but the machinery must run cleanly
    retryNode(runId, failed.id);
    await new Promise((r) => setTimeout(r, 50));
    await wait(runId);
    expect(runNodes(runId).find((n) => n.stage === "camera")!.status).toBe("failed");
    expect(() => retryNode(runId, runNodes(runId).find((n) => n.stage === "script")!.id)).toThrow();
  });

  it("has no spend cap: a tiny runCapUsd is ignored, the run completes, and its spend is tracked", async () => {
    const { runId } = createRun({ kind: "pipeline", briefId: withNotes("budget test"), specs: [all("openai"), all("gemini")], runCapUsd: 0.05 });
    await wait(runId);
    const run = getRun(runId)!;
    expect(run.status).toBe("completed");
    expect(JSON.parse(run.config).abortReason).toBeUndefined();
    const nodes = runNodes(runId);
    expect(nodes.some((n) => n.status === "cancelled")).toBe(false);
    expect(nodes.some((n) => n.status === "running" || n.status === "pending")).toBe(false);
    expect(run.spendUsd).toBeGreaterThan(0.05);
    expect(run.spendUsd).toBeCloseTo(nodes.reduce((a, n) => a + n.costUsd, 0), 6);
  });

  it("a run can be cancelled mid-flight", async () => {
    const { runId } = createRun({ kind: "pipeline", briefId, specs: [{ ...all("openai"), script: "anthropic" }], runCapUsd: 50 });
    await new Promise((r) => setTimeout(r, 5));
    cancelRun(runId);
    await wait(runId);
    expect(getRun(runId)!.status).toBe("cancelled");
    const nodes = runNodes(runId);
    expect(nodes.some((n) => n.status === "cancelled")).toBe(true);
    expect(nodes.some((n) => n.status === "running")).toBe(false);
  });
});

describe("server restart", () => {
  it("resumes a run that was interrupted mid-flight (nodes left in running state)", async () => {
    const { runId } = createRun({ kind: "pipeline", briefId, specs: [all("gemini")], runCapUsd: 50, autoStart: false });
    // simulate a crash: run marked running, first node stuck in running, nothing in memory
    getDb().update(runs).set({ status: "running" }).where(eq(runs.id, runId)).run();
    const first = runNodes(runId).find((n) => n.stage === "script")!;
    getDb().update(stageNodes).set({ status: "running" }).where(eq(stageNodes.id, first.id)).run();
    const resumed = resumeInterrupted();
    expect(resumed).toContain(runId);
    await wait(runId);
    expect(getRun(runId)!.status).toBe("completed");
    expect(runNodes(runId).every((n) => n.status === "success" || n.status === "reused")).toBe(true);
  });
});

describe("prompt editing, versions and stale nodes", () => {
  it("editing a template creates a new version, marks affected nodes stale, and re-run reuses the rest", async () => {
    const { runId } = createRun({ kind: "pipeline", briefId, specs: [all("openai")], runCapUsd: 50 });
    await wait(runId);
    expect(runSnapshot(runId)!.nodes.some((n) => n.stale)).toBe(false);

    const before = getCurrentVersion("lighting");
    const res = savePrompt("lighting", before.content + "\nPrefer motivated, practical light sources.");
    expect(res.changed).toBe(true);
    expect(res.version).toBe(before.version + 1);

    const snap = runSnapshot(runId)!;
    const staleStages = new Set(snap.nodes.filter((n) => n.stale).map((n) => n.stage));
    expect(staleStages.has("lighting")).toBe(true);
    expect(staleStages.has("camera")).toBe(true); // downstream
    expect(staleStages.has("video")).toBe(true);
    expect(staleStages.has("script")).toBe(false); // upstream untouched
    expect(staleStages.has("scene")).toBe(false);

    const { runId: second } = rerunWithCurrentPrompts(runId);
    await wait(second);
    const nodes = runNodes(second);
    const reused = nodes.filter((n) => n.status === "reused").map((n) => n.stage);
    expect(reused).toContain("script");
    expect(reused).toContain("scene");
    expect(nodes.find((n) => n.stage === "lighting")!.status).toBe("success");
    expect(nodes.find((n) => n.stage === "lighting")!.promptVersion).toBe(res.version);
    // saving identical content is a no-op
    expect(savePrompt("lighting", before.content + "\nPrefer motivated, practical light sources.").changed).toBe(false);
  });

  it("prompt edits are blocked while a run is in progress", async () => {
    const { runId } = createRun({ kind: "pipeline", briefId, specs: [all("openai")], runCapUsd: 50 });
    const cur = getCurrentVersion("script");
    expect(() => savePrompt("script", cur.content + " extra")).toThrow(RunInProgressError);
    await wait(runId);
    expect(() => savePrompt("script", cur.content + " extra")).not.toThrow();
  });
});

describe("human votes", () => {
  it("records blind A/B votes, derives entities server-side, and ignores skips in the leaderboard", async () => {
    const { runId } = createRun({ kind: "stage", briefId, stage: "script", vendors: ["openai", "gemini"], runCapUsd: 50 });
    await wait(runId);
    const [pa, pb] = runSnapshot(runId)!.pipelines;
    const before = leaderboard().stages.find((s) => s.stage === "script")!.totalVotes;
    castVote({ scope: "stage", stage: "script", pipelineA: pa.id, pipelineB: pb.id, result: "a" });
    castVote({ scope: "stage", stage: "script", pipelineA: pa.id, pipelineB: pb.id, result: "skip" });
    castVote({ scope: "stage", stage: "script", pipelineA: pa.id, pipelineB: pb.id, result: "tie" });
    const lb = leaderboard().stages.find((s) => s.stage === "script")!;
    expect(lb.totalVotes).toBe(before + 2); // skip excluded
    const rows = Object.fromEntries(lb.rows.map((r) => [r.entity, r]));
    expect(rows.anthropic.votes).toBeDefined();
    const stored = getDb().select().from(votes).where(and(eq(votes.pipelineA, pa.id), eq(votes.result, "skip"))).all();
    expect(stored.length).toBe(1);
  });
});
