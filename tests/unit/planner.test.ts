import { describe, expect, it } from "vitest";
import { CAPABILITY_MATRIX, STAGE_ORDER, isEligible, type StageId } from "@/config/capabilities";
import { generateMatrix, planPipelines, validateSpec, PlanError, computeStale } from "@/lib/pipeline/planner";
import type { PipelineSpec } from "@/lib/pipeline/types";

const versions = Object.fromEntries(STAGE_ORDER.map((s) => [s, 1]));
const ctx = { promptVersions: versions, styleVersion: 1, briefHash: "b1" };

const all = (v: "openai" | "gemini"): PipelineSpec => ({ ...Object.fromEntries(STAGE_ORDER.map((s) => [s, v])), video: "gemini" }) as PipelineSpec; // only Gemini can do video
const claudeText = (media: "openai" | "gemini"): PipelineSpec => ({
  ...all(media),
  script: "anthropic", character: "anthropic", scene: "anthropic", actions: "anthropic", lighting: "anthropic", camera: "anthropic",
});

describe("capability matrix enforcement", () => {
  it("Claude is only eligible for text stages 1-6", () => {
    for (const stage of ["characterImage", "keyframes", "video"] as StageId[]) {
      expect(isEligible(stage, "anthropic")).toBe(false);
      expect(CAPABILITY_MATRIX[stage].vendors).not.toContain("anthropic");
    }
    for (const stage of ["script", "character", "scene", "actions", "lighting", "camera"] as StageId[]) {
      expect(isEligible(stage, "anthropic")).toBe(true);
    }
  });

  it("the planner rejects a Claude image/video assignment", () => {
    for (const stage of ["characterImage", "keyframes", "video"] as StageId[]) {
      const spec = { ...all("openai"), [stage]: "anthropic" } as PipelineSpec;
      expect(() => validateSpec(spec)).toThrow(PlanError);
      expect(() => planPipelines([spec], ctx)).toThrow(/not eligible/);
    }
  });

  it("the full matrix never schedules Claude on image/video stages", () => {
    const { specs, total } = generateMatrix(STAGE_ORDER, {}, 100000);
    expect(total).toBe(3 ** 6 * 3 ** 5 * 2); // 6 text stages x 5 image stages (3 vendors) x video (Gemini, ByteDance)
    for (const s of specs.slice(0, 500)) for (const m of ["characterImage", "productImage", "locationImage", "shotSetting", "keyframes", "video"] as const) expect(s[m]).not.toBe("anthropic");
    const plan = planPipelines(generateMatrix(STAGE_ORDER, {}, 40).specs, ctx);
    for (const n of plan.nodes) {
      if (["characterImage", "productImage", "locationImage", "shotSetting", "keyframes", "video"].includes(n.stage)) expect(n.vendor).not.toBe("anthropic");
    }
  });
});

describe("DAG dedupe / cache", () => {
  it("identical (stage, vendor, model, promptVersion, upstream) nodes run once", () => {
    const plan = planPipelines([all("openai"), claudeText("openai"), claudeText("gemini")], ctx);
    expect(plan.totals.nodesTotal).toBe(36); // 3 pipelines x 12 stages
    // the two Claude-text pipelines share all 6 text nodes
    // the video uses each pipeline's keyframes and character sheet, so a different image vendor means a different video
    // shared: the 6 Claude text nodes, and the OpenAI product sheet (it does not depend on the text)
    expect(plan.totals.nodesUnique).toBe(36 - 7);
    expect(plan.totals.nodesDeduped).toBe(7);
    const [, b, c] = plan.pipelines;
    expect(b.nodeKeys.script).toBe(c.nodeKeys.script);
    expect(b.nodeKeys.camera).toBe(c.nodeKeys.camera);
    expect(b.nodeKeys.keyframes).not.toBe(c.nodeKeys.keyframes); // different image vendor
    expect(b.nodeKeys.video).not.toBe(c.nodeKeys.video); // video starts from each pipeline's own keyframes
  });

  it("a different upstream vendor changes downstream keys", () => {
    const a = planPipelines([{ ...all("openai") }], ctx).pipelines[0];
    const b = planPipelines([{ ...all("openai"), script: "gemini" }], ctx).pipelines[0];
    expect(a.nodeKeys.script).not.toBe(b.nodeKeys.script);
    expect(a.nodeKeys.character).not.toBe(b.nodeKeys.character);
  });

  it("a new prompt version produces new keys; cached keys are marked reused with zero cost", () => {
    const base = planPipelines([all("openai")], ctx);
    const bumped = planPipelines([all("openai")], { ...ctx, promptVersions: { ...versions, scene: 2 } });
    expect(bumped.pipelines[0].nodeKeys.script).toBe(base.pipelines[0].nodeKeys.script);
    expect(bumped.pipelines[0].nodeKeys.scene).not.toBe(base.pipelines[0].nodeKeys.scene);
    const cached = planPipelines([all("openai")], { ...ctx, cachedKeys: new Set(base.nodes.map((n) => n.key)) });
    expect(cached.totals.nodesReused).toBe(cached.totals.nodesUnique);
    expect(cached.totals.estCostUsd).toBe(0);
    expect(cached.totals.uniqueCalls).toBe(0);
  });
});

describe("stale marking after a prompt edit", () => {
  const nodes = [
    { id: "n1", stage: "script", promptVersion: 1, styleVersion: 1, deps: [] },
    { id: "n2", stage: "character", promptVersion: 1, styleVersion: 1, deps: ["n1"] },
    { id: "n3", stage: "scene", promptVersion: 1, styleVersion: 1, deps: ["n1", "n2"] },
    { id: "n4", stage: "camera", promptVersion: 1, styleVersion: 1, deps: ["n3"] },
  ];
  it("marks the edited stage and everything downstream", () => {
    const stale = computeStale(nodes, { prompts: { script: 1, character: 2, scene: 1, camera: 1 }, style: 1 });
    expect([...stale].sort()).toEqual(["n2", "n3", "n4"]);
  });
  it("nothing is stale when versions match", () => {
    expect(computeStale(nodes, { prompts: { script: 1, character: 1, scene: 1, camera: 1 }, style: 1 }).size).toBe(0);
  });
  it("a global style change marks every node stale", () => {
    expect(computeStale(nodes, { prompts: {}, style: 2 }).size).toBe(4);
  });
});

describe("Omni video input", () => {
  it("sends the keyframe as first frame and the character sheet as a tagged reference", async () => {
    const { omniInput } = await import("@/lib/providers/gemini");
    const img = (s: string) => ({ bytes: Buffer.from(s), mime: "image/png" });
    expect(omniInput({ prompt: "p", aspectRatio: "16:9", durationSec: 3 })).toBe("p");
    const input = omniInput({ prompt: "A runner", aspectRatio: "16:9", durationSec: 3, firstFrame: img("kf"), references: [img("char")] }) as any[];
    expect(input.map((x) => x.type)).toEqual(["image", "image", "text"]);
    expect(Buffer.from(input[0].data, "base64").toString()).toBe("kf");
    expect(Buffer.from(input[1].data, "base64").toString()).toBe("char");
    expect(input[2].text.startsWith("<FIRST_FRAME>\nA runner")).toBe(true);
    expect(input[2].text).toContain("<IMAGE_REF_0>");
  });

  it("tags the Director's keyframe as a loose composition guide and numbers the product views", async () => {
    const { omniInput } = await import("@/lib/providers/gemini");
    const img = (s: string, label: string) => ({ bytes: Buffer.from(s), mime: "image/png", label });
    const input = omniInput({
      prompt: "p",
      aspectRatio: "16:9",
      durationSec: 6,
      references: [img("kf", "composition guide for the opening of s1 (framing, set and light; not a frame to copy)"), img("a", "the product: Cup (view 1 of 2)"), img("b", "the product: Cup (view 2 of 2)")],
    }) as any[];
    const text = input.at(-1).text as string;
    expect(text).not.toContain("<FIRST_FRAME>");
    expect(text).toMatch(/<IMAGE_REF_0> is a composition guide.*do not copy this image/);
    expect(text).toContain("The product must look exactly like <IMAGE_REF_2> (view 2 of 2)");
  });
});

describe("full cast", () => {
  it("each shot's prompt lists only the people in it; legacy single-character output still works", async () => {
    const { castOf, shotCast, castLine } = await import("@/lib/pipeline/cast");
    const character = {
      characters: [
        { id: "c1", name: "Theo", role: "main", appearance: "a", wardrobe: "w", personality: "p", consistencyTokens: ["beard", "orange tee"] },
        { id: "c2", name: "Mia", role: "supporting", appearance: "a", wardrobe: "w", personality: "p", consistencyTokens: ["helmet", "linen shirt"] },
      ],
    };
    const actions = { shots: [{ shotId: "s1", characters: ["c2"] }, { shotId: "s2", characters: ["c1"] }, { shotId: "s3", characters: [] }] };
    expect(shotCast(character, actions, "s1").map((c) => c.name)).toEqual(["Mia"]);
    expect(castLine(shotCast(character, actions, "s2"))).toBe("Theo (beard, orange tee)");
    expect(castLine(shotCast(character, actions, "s3"))).toBe("no people on screen in this shot");
    // legacy: one character object, actions without a cast list -> that character in every shot
    const legacy = { name: "Ana", appearance: "a", wardrobe: "w", personality: "p", consistencyTokens: ["x", "y"] };
    expect(castOf(legacy).map((c) => c.id)).toEqual(["c1"]);
    expect(shotCast(legacy, { shots: [{ shotId: "s1" }] }, "s1").map((c) => c.name)).toEqual(["Ana"]);
  });

  it("the compiler makes one character-sheet prompt per cast member and per-shot cast lines", async () => {
    const { compileStagePrompts } = await import("@/lib/pipeline/compiler");
    const { STAGES } = await import("@/lib/pipeline/stages");
    const brief = { id: "b", name: "n", product: "Glacier", audience: "a", tone: "t", durationSec: 8, aspectRatio: "16:9", brandNotes: "" };
    const style = { tone: "t", visualStyle: "v", aspectRatio: "16:9", durationSec: 8, extraInstructions: "" };
    const upstream = {
      script: { shots: [{ id: "s1", description: "a woman cycles", durationSec: 3 }, { id: "s2", description: "a man hikes", durationSec: 3 }] },
      character: { characters: [
        { id: "c1", name: "Theo", role: "main", appearance: "bearded man", wardrobe: "orange tee", personality: "p", consistencyTokens: ["beard", "orange tee"] },
        { id: "c2", name: "Mia", role: "supporting", appearance: "woman", wardrobe: "linen shirt", personality: "p", consistencyTokens: ["helmet", "linen shirt"] },
      ] },
      actions: { shots: [{ shotId: "s1", characters: ["c2"], action: "rides", blocking: "b" }, { shotId: "s2", characters: ["c1"], action: "drinks", blocking: "b" }] },
    };
    const sheets = compileStagePrompts("characterImage", STAGES.characterImage.defaultTemplate, brief, style, upstream);
    expect(sheets.map((p) => p.shotId)).toEqual(["c1", "c2"]);
    expect(sheets[1].text).toContain("Mia");
    expect(sheets[1].text).not.toContain("Theo");
    const kf = compileStagePrompts("keyframes", STAGES.keyframes.defaultTemplate, brief, style, upstream);
    expect(kf[0].text).toContain("Mia (helmet, linen shirt)");
    expect(kf[0].text).not.toContain("Theo");
    expect(kf[1].text).toContain("Theo (beard, orange tee)");
  });
});

describe("stages skipped for the video vendor", () => {
  it("a Seedance pipeline drops character sheets; an Omni pipeline keeps them; text nodes stay shared", async () => {
    const { planPipelines } = await import("@/lib/pipeline/planner");
    const { STAGE_ORDER, effectiveSpec } = await import("@/config/capabilities");
    const base = Object.fromEntries(STAGE_ORDER.map((s) => [s, s === "script" || s === "character" || s === "scene" || s === "actions" || s === "lighting" || s === "camera" ? "anthropic" : "gemini"])) as any;
    const omni = { ...base, video: "gemini" };
    const seedance = { ...base, video: "bytedance" };
    expect(effectiveSpec(seedance).characterImage).toBeUndefined();
    expect(effectiveSpec(omni).characterImage).toBe("gemini");
    const plan = planPipelines([omni, seedance], { promptVersions: {}, styleVersion: 1, briefHash: "b" });
    const [po, ps] = plan.pipelines;
    expect(po.nodeKeys.characterImage).toBeDefined();
    expect(ps.nodeKeys.characterImage).toBeUndefined();
    expect(ps.spec.characterImage).toBeUndefined(); // stored spec says what actually ran
    expect(ps.nodeKeys.script).toBe(po.nodeKeys.script);
    expect(ps.nodeKeys.keyframes).not.toBe(po.nodeKeys.keyframes); // made without the sheets
  });
});
