import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { getAdapter } from "@/lib/providers";
import { RefusalError } from "@/lib/providers/types";
import { retryNode, videoInputAttempts } from "@/lib/pipeline/runner";
import { STAGE_ORDER } from "@/config/capabilities";
import { getDb } from "@/lib/db/client";
import { apiCalls, artifacts } from "@/lib/db/schema";
import { findFfmpeg, mediaPath, saveMedia } from "@/lib/media";
import { appendEndCard, logoLayout, probeVideo } from "@/lib/endcard";
import { getCurrentVersion } from "@/lib/pipeline/prompts";
import { assetUseFor, endCardText, normalizeAssets, normalizeEndCard, REPLACED_PROMPT } from "@/lib/pipeline/assets";
import { runNodes } from "@/lib/pipeline/repo";
import { createBrief, getBrief, listBriefs, planRun, createRun } from "@/lib/pipeline/service";
import { waitForRuns } from "@/lib/demo";
import { ensureBooted } from "@/lib/boot";
import { briefSchema } from "@/lib/schemas";
import type { BriefAssets, EndCardSettings, PipelineSpec } from "@/lib/pipeline/types";
import { POST as upload } from "@/app/api/uploads/route";

const gemini = { ...Object.fromEntries(STAGE_ORDER.map((s) => [s, "gemini"])) } as PipelineSpec;
/** A valid 8x8 PNG (the logo must decode for the end card). */
function makePng(w = 8, h = 8): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const t = Buffer.from(type); const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.concat(Array.from({ length: h }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 0xc0)])));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const PNG = makePng();

let base: ReturnType<typeof listBriefs>[number];
const photo = () => ({ path: saveMedia(PNG, "image/png"), mime: "image/png" as const });

function briefWith(assets: BriefAssets, endCard?: EndCardSettings) {
  const { name: _name, id: _id, ...rest } = base; // eslint-disable-line @typescript-eslint/no-unused-vars
  return createBrief({ ...rest, name: `assets ${Math.random()}`, assets, ...(endCard ? { endCard } : {}) });
}
const nodeArts = (nodeId: string) => getDb().select().from(artifacts).all().filter((a) => a.nodeId === nodeId);

// own data dir, so this file can run in parallel with the other DB tests
process.env.DATA_DIR = ".test-data-assets";

beforeAll(() => {
  fs.rmSync(path.resolve(process.cwd(), ".test-data-assets"), { recursive: true, force: true });
  ensureBooted();
  base = listBriefs()[0];
});

describe("brief uploads: matching", () => {
  it("matches uploads to items by position, product uses all photos as references", () => {
    const [a, b, c] = [photo(), photo(), photo()];
    const assets: BriefAssets = { product: { asReference: true, images: [a, b] }, characters: { asReference: false, images: [c] } };
    expect(assetUseFor("productImage", 0, assets)).toEqual({ kind: "reference", images: [a, b] });
    expect(assetUseFor("characterImage", 0, assets)).toEqual({ kind: "replace", image: c });
    expect(assetUseFor("characterImage", 1, assets)).toBeNull(); // second cast member is generated
    expect(assetUseFor("keyframes", 0, assets)).toBeNull();
  });

  it("stores uploads on the brief and drops empty groups", () => {
    const p = photo();
    const parsed = briefSchema.parse({ ...base, assets: { product: { asReference: false, images: [p] }, angles: { asReference: true, images: [] } } });
    const b = createBrief(parsed);
    expect(getBrief(b.id)!.assets).toEqual({ product: { asReference: false, images: [p] } });
    expect(normalizeAssets({ characters: { images: [{ path: "x" }] } })).toEqual({}); // malformed entries are dropped
    expect(() => briefSchema.parse({ ...base, assets: { product: { asReference: false, images: [{ path: "../../etc/passwd", mime: "image/png" }] } } })).toThrow();
  });
});

describe("brief uploads: runs (mock)", () => {
  it("replace: the upload becomes the image, no vendor call, no cost; keyframes use it as a reference", async () => {
    const p = photo();
    const b = briefWith({ product: { asReference: false, images: [p] } });
    const { runId } = createRun({ kind: "pipeline", briefId: b.id, specs: [gemini], runCapUsd: 50 });
    await waitForRuns([runId], 60000);
    const nodes = runNodes(runId);
    expect(nodes.every((n) => n.status === "success")).toBe(true);
    const prod = nodes.find((n) => n.stage === "productImage")!;
    expect(prod.costUsd).toBe(0);
    expect(JSON.parse(prod.prompts!)[0].text).toBe(REPLACED_PROMPT);
    const [art] = nodeArts(prod.id);
    expect(art.path).toBe(p.path);
    expect(JSON.parse(art.meta!).provided).toBe(true);
    expect(getDb().select().from(apiCalls).all().filter((c) => c.nodeId === prod.id)).toHaveLength(0);
    const kf = nodes.find((n) => n.stage === "keyframes")!;
    expect(nodeArts(kf.id).every((k) => JSON.parse(k.meta!).referenceArtifactIds.includes(art.id))).toBe(true);
  });

  it("reference: the model still generates, with the upload first in its references and a note in the prompt", async () => {
    const [c1] = [photo()];
    const b = briefWith({ characters: { asReference: true, images: [c1] } });
    const { runId } = createRun({ kind: "pipeline", briefId: b.id, specs: [gemini], runCapUsd: 50 });
    await waitForRuns([runId], 60000);
    const sheet = runNodes(runId).find((n) => n.stage === "characterImage")!;
    expect(sheet.status).toBe("success");
    const prompts = JSON.parse(sheet.prompts!) as { text: string }[];
    expect(prompts[0].text).toMatch(/real photo of this person/);
    const arts = nodeArts(sheet.id).map((a) => ({ ...a, m: JSON.parse(a.meta!) }));
    const first = arts.find((a) => a.shotId === arts.map((x) => x.shotId).sort()[0])!;
    expect(first.path).not.toBe(c1.path); // generated, not copied
    expect(first.m.referenceArtifactIds[0]).toBe(`upload:${c1.path}`);
    // only the first cast member has a photo: any others carry no upload reference
    expect(arts.filter((a) => a.m.uploadReferences).length).toBe(1);
  });

  it("changing an upload or the replace/reference choice changes the image node keys but not the text ones", () => {
    const p = photo();
    const keys = (assets: BriefAssets) => {
      const b = briefWith(assets);
      const { plan } = planRun({ kind: "pipeline", briefId: b.id, specs: [gemini] });
      return Object.fromEntries(plan.nodes.map((n) => [n.stage, n.key]));
    };
    const none = keys({});
    const rep = keys({ product: { asReference: false, images: [p] } });
    const ref = keys({ product: { asReference: true, images: [p] } });
    expect(rep.script).toBe(none.script);
    expect(rep.productImage).not.toBe(none.productImage);
    expect(ref.productImage).not.toBe(rep.productImage);
    expect(rep.keyframes).not.toBe(none.keyframes); // downstream of the product image
    expect(rep.locationImage).toBe(none.locationImage); // not affected
  });
});

describe("upload endpoint", () => {
  const post = (file: File) => {
    const fd = new FormData();
    fd.append("file", file);
    return upload(new Request("http://x/api/uploads", { method: "POST", body: fd }));
  };
  it("saves a PNG and rejects other types", async () => {
    const res = await post(new File([new Uint8Array(PNG)], "a.png", { type: "image/png" }));
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.path).toMatch(/^[0-9a-f-]{36}\.png$/);
    expect((await post(new File(["<svg/>"], "a.svg", { type: "image/svg+xml" }))).status).toBe(400);
  });
});

describe("logo end card (mock)", () => {
  it("adds the card to the final video, and changes only the video node key", { timeout: 120000 }, async () => {
    const logo = photo();
    const off = briefWith({});
    const on = briefWith({}, { enabled: true, logo, text: "", logoOnly: false, background: "#000000" });
    const key = (id: string) => Object.fromEntries(planRun({ kind: "pipeline", briefId: id, specs: [gemini] }).plan.nodes.map((n) => [n.stage, n.key]));
    const [k0, k1] = [key(off.id), key(on.id)];
    expect(k1.keyframes).toBe(k0.keyframes);
    expect(k1.video).not.toBe(k0.video);

    const { runId } = createRun({ kind: "pipeline", briefId: on.id, specs: [gemini], runCapUsd: 50 });
    await waitForRuns([runId], 90000);
    const video = runNodes(runId).find((n) => n.stage === "video")!;
    expect(video.status).toBe("success");
    const out = JSON.parse(video.output!);
    if (!findFfmpeg()) return expect(out.endCard).toMatch(/^skipped/); // machines without ffmpeg still finish the run
    expect(out.endCard).toBe("added");
    const final = nodeArts(video.id).find((a) => a.kind === "video_final")!;
    const meta = JSON.parse(final.meta!);
    expect(meta.endCard.logo).toBe(true);
    expect(meta.endCard.text.length).toBeGreaterThan(0); // the script's tagline, since the brief's end line is empty
    const clipsSec = nodeArts(video.id).filter((a) => a.kind === "video").length * 2; // mock clips are 2 s
    expect(probeVideo(findFfmpeg()!, mediaPath(final.path))!.duration).toBeGreaterThan(clipsSec + 2);
  });
});

describe("end card line", () => {
  const logo = { path: "logo.png", mime: "image/png" };
  it("logo only shows no line, but only when there is a logo to show", () => {
    expect(endCardText({ logo, text: "Escape Into Sound.", logoOnly: true }, "tagline")).toBe("");
    expect(endCardText({ logo: null, text: "", logoOnly: true }, "tagline")).toBe("tagline");
  });
  it("otherwise the brief's end line, else the script's tagline", () => {
    expect(endCardText({ logo, text: " Escape Into Sound. ", logoOnly: false }, "tagline")).toBe("Escape Into Sound.");
    expect(endCardText({ logo, text: "", logoOnly: false }, " tagline ")).toBe("tagline");
    expect(endCardText({ logo, text: "", logoOnly: false }, undefined)).toBe("");
  });
  it("older briefs without the setting read as not logo-only", () => {
    expect(normalizeEndCard({ enabled: true, logo, text: "x", background: "#000000" }).logoOnly).toBe(false);
  });
});

describe("end card background, read from the logo", () => {
  const S = 64;
  /** A square RGBA logo: `edge` colour on the outer ring (alpha included), `mark` colour inside. */
  const logoPx = (edge: number[], mark: number[]) => {
    const px = new Uint8Array(S * S * 4);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) px.set(x < 2 || y < 2 || x >= S - 2 || y >= S - 2 || (x - 32) ** 2 + (y - 32) ** 2 > 400 ? edge : mark, (y * S + x) * 4);
    return px;
  };
  it("a logo with its own background in the video's shape fills the card, on the colour of its edges", () => {
    expect(logoLayout(logoPx([20, 22, 30, 255], [220, 220, 220, 255]), S, 1376 / 768, 16 / 9)).toEqual({ background: "#14161e", fill: true });
  });
  it("a logo with its own background in another shape is centred on the colour of its edges", () => {
    expect(logoLayout(logoPx([255, 255, 255, 255], [200, 0, 0, 255]), S, 1, 16 / 9)).toEqual({ background: "#ffffff", fill: false });
  });
  it("a transparent logo gets a dark card when light and a white card when dark", () => {
    expect(logoLayout(logoPx([0, 0, 0, 0], [240, 240, 240, 255]), S, 1, 16 / 9)).toEqual({ background: "#0a0a0a", fill: false });
    expect(logoLayout(logoPx([0, 0, 0, 0], [20, 20, 20, 255]), S, 1, 16 / 9)).toEqual({ background: "#ffffff", fill: false });
  });
});

describe("prompt upgrades", () => {
  it("new script prompt asks for ad structure and a tagline; video prompt asks for sound effects, no speech", () => {
    const s = getCurrentVersion("script").content;
    expect(s).toMatch(/tagline/);
    expect(s).toMatch(/hero product shot/);
    expect(getCurrentVersion("video").content).toMatch(/No speech, no dialogue/);
  });
});

describe("end card: a damaged logo fails fast instead of hanging", () => {
  it("skips the card with a clear reason", { timeout: 60000 }, async () => {
    if (!findFfmpeg()) return;
    const bad = { path: saveMedia(Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex"), "image/png"), mime: "image/png" };
    const video = saveMedia(fs.readFileSync("assets/placeholder-gemini.mp4"), "video/mp4");
    await expect(appendEndCard(video, { logoPath: bad.path, text: "x" })).rejects.toThrow(/could not be read/);
  });
});

describe("video: input-image refusals, partial spend, retry keeps finished clips (mock)", () => {
  const seedance = { ...gemini, video: "bytedance" } as PipelineSpec;
  const allVideoArts = (nodeId: string) => nodeArts(nodeId).filter((a) => a.kind === "video").map((a) => ({ ...a, m: JSON.parse(a.meta!) }));

  it("a refused keyframe falls back to references, then to text only; refusals cost nothing", { timeout: 60000 }, async () => {
    const adapter = getAdapter("bytedance");
    const real = adapter.generateVideo.bind(adapter);
    const spy = vi.spyOn(adapter, "generateVideo").mockImplementation(async (req) => {
      // like Seedance: any image with a person is refused; the character sheet counts as one
      if (req.firstFrame || req.references?.some((r) => !/product/.test(r.label ?? ""))) throw new RefusalError("ByteDance 400 InputImageSensitiveContentDetected.PrivacyInformation: the input image 'content[1]' may contain real person");
      return real(req);
    });
    try {
      const b = briefWith({});
      const { runId } = createRun({ kind: "pipeline", briefId: b.id, specs: [seedance], runCapUsd: 50 });
      await waitForRuns([runId], 60000);
      expect(runNodes(runId).some((n) => n.stage === "characterImage")).toBe(false); // skipped for Seedance
      const video = runNodes(runId).find((n) => n.stage === "video")!;
      expect(video.status).toBe("success");
      const clips = allVideoArts(video.id);
      expect(clips.length).toBeGreaterThan(1);
      for (const c of clips) {
        expect(c.m.inputs).toBe("product reference"); // keyframe refused, the product sheet accepted
        expect(c.m.refusedInputs).toEqual(["keyframe"]);
      }
      expect(JSON.parse(video.output!).items.every((x: any) => x.inputs === "product reference")).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it("a failed video node books the clips that finished, and its retry only makes the missing ones", { timeout: 60000 }, async () => {
    const adapter = getAdapter("gemini");
    const real = adapter.generateVideo.bind(adapter);
    let failOnce = true;
    const calls: string[] = [];
    const spy = vi.spyOn(adapter, "generateVideo").mockImplementation(async (req) => {
      const shot = /Shot (s\d+)/.exec(req.prompt)?.[1] ?? "?";
      calls.push(shot);
      if (shot === "s2" && failOnce) {
        failOnce = false;
        throw new Error("network down");
      }
      return real(req);
    });
    try {
      const b = briefWith({});
      const { runId } = createRun({ kind: "pipeline", briefId: b.id, specs: [gemini], runCapUsd: 50 });
      await waitForRuns([runId], 60000);
      let video = runNodes(runId).find((n) => n.stage === "video")!;
      expect(video.status).toBe("failed");
      const before = allVideoArts(video.id);
      expect(before.length).toBeGreaterThan(0); // the other clips finished
      expect(video.costUsd).toBeGreaterThan(0); // and their cost is booked
      const firstCost = video.costUsd;
      const shots = new Set(calls);
      calls.length = 0;
      retryNode(runId, video.id);
      await waitForRuns([runId], 60000);
      video = runNodes(runId).find((n) => n.stage === "video")!;
      expect(video.status).toBe("success");
      expect(calls).toEqual(["s2"]); // only the missing clip was made again
      expect(allVideoArts(video.id).length).toBe(shots.size); // no duplicates
      expect(video.costUsd).toBeGreaterThan(firstCost);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("video input attempts", () => {
  it("tries keyframe, then character + product sheets, then product sheet, then text", () => {
    const ref = (id: string) => ({ image: { bytes: Buffer.alloc(1), mime: "image/png", label: id }, artifactId: id });
    const [kf, sheet, prod] = [ref("kf"), ref("sheet"), ref("product")];
    expect(videoInputAttempts(kf, [sheet, prod], prod).map((a) => a.label)).toEqual(["keyframe", "character and product references", "product reference", "text only"]);
    expect(videoInputAttempts(kf, [prod], prod).map((a) => a.label)).toEqual(["keyframe", "product reference", "text only"]); // no sheets (Seedance)
    expect(videoInputAttempts(undefined, [], undefined).map((a) => a.label)).toEqual(["text only"]);
  });
});
