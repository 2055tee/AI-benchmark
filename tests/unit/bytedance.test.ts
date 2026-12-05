import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ByteDanceAdapter } from "@/lib/providers/bytedance";
import { RefusalError } from "@/lib/providers/types";

// A fake BytePlus ModelArk server: records every request and answers like the real API.
type Call = { method: string; url: string; body: any };
let calls: Call[];
let taskPolls: number;

function fakeFetch(opts: { imageError?: string; taskStatus?: string } = {}) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method: init?.method ?? "GET", url, body });
    const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
    if (url.endsWith("/images/generations")) {
      if (opts.imageError) return json({ data: [{ error: { code: opts.imageError, message: "blocked" } }] });
      return json({ data: [{ b64_json: Buffer.from("PNGDATA").toString("base64"), size: "2048x1152" }], usage: { generated_images: 1 } });
    }
    if (url.endsWith("/contents/generations/tasks")) return json({ id: "cgt-test-1" });
    if (url.includes("/contents/generations/tasks/")) {
      taskPolls++;
      if (taskPolls < 2) return json({ id: "cgt-test-1", status: "running" });
      if (opts.taskStatus === "failed") return json({ id: "cgt-test-1", status: "failed", error: { code: "OutputVideoSensitiveContentDetected", message: "policy" } });
      return json({ id: "cgt-test-1", status: "succeeded", duration: 4, content: { video_url: "https://cdn.example/video.mp4" } });
    }
    if (url === "https://cdn.example/video.mp4") return new Response(Buffer.from("MP4DATA"), { status: 200 });
    return json({ error: { code: "NotFound", message: url } }, 404);
  });
}

const img = (s: string) => ({ bytes: Buffer.from(s), mime: "image/png", label: s });
const adapter = () => new ByteDanceAdapter({ mockResolver: () => false, retryBaseMs: 1 });

beforeEach(() => {
  calls = [];
  taskPolls = 0;
  process.env.ARK_API_KEY = "test-key";
  vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 200 });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("ByteDance (BytePlus ModelArk)", () => {
  it("Seedream: sends prompt, size, base64 references and no watermark; bills output + reference images", async () => {
    vi.stubGlobal("fetch", fakeFetch());
    const r = await adapter().generateImage({ prompt: "A coffee bag", aspectRatio: "16:9", references: [img("set"), img("bag")] });
    expect(r.bytes.toString()).toBe("PNGDATA");
    const c = calls[0];
    expect(c.method).toBe("POST");
    expect(c.url).toBe("https://ark.ap-southeast.bytepluses.com/api/v3/images/generations");
    expect(c.body.model).toBe("dola-seedream-5-5-261028");
    expect(c.body.size).toBe("2048x1152");
    expect(c.body.watermark).toBe(false);
    expect(c.body.response_format).toBe("b64_json");
    expect(c.body.image).toEqual([`data:image/png;base64,${Buffer.from("set").toString("base64")}`, `data:image/png;base64,${Buffer.from("bag").toString("base64")}`]);
    expect(c.body.prompt).toContain("Reference image 1: set.");
    expect(r.costUsd).toBeCloseTo(0.02 + 2 * 0.008, 6);
  });

  it("Seedream: a content-safety error is a refusal, not a failure", async () => {
    vi.stubGlobal("fetch", fakeFetch({ imageError: "OutputImageSensitiveContentDetected" }));
    await expect(adapter().generateImage({ prompt: "x", aspectRatio: "16:9" })).rejects.toBeInstanceOf(RefusalError);
  });

  it("Seedance: first frame (adaptive ratio, 4 s minimum, audio on), polls the task, downloads and bills 4 s", async () => {
    vi.stubGlobal("fetch", fakeFetch());
    const r = await adapter().generateVideo({ prompt: "Pour the coffee", aspectRatio: "16:9", durationSec: 3, firstFrame: img("kf"), references: [img("leo")] });
    expect(r.bytes.toString()).toBe("MP4DATA");
    const create = calls.find((c) => c.method === "POST")!;
    expect(create.url).toBe("https://ark.ap-southeast.bytepluses.com/api/v3/contents/generations/tasks");
    expect(create.body.model).toBe("dreamina-seedance-2-5-flash-261115");
    expect(create.body.duration).toBe(4);
    expect(create.body.ratio).toBe("adaptive");
    expect(create.body.generate_audio).toBe(true);
    expect(create.body.watermark).toBe(false);
    // first frame and reference images cannot be mixed: only the first frame is sent
    expect(create.body.content.map((x: any) => x.role ?? x.type)).toEqual(["text", "first_frame"]);
    expect(calls.filter((c) => c.url.includes("/tasks/cgt-test-1")).length).toBe(2);
    expect(r.seconds).toBe(4);
    expect(r.costUsd).toBeCloseTo(4 * 0.1512, 6);
  });

  it("Seedance: without a first frame, references go in as reference images", async () => {
    vi.stubGlobal("fetch", fakeFetch());
    await adapter().generateVideo({ prompt: "x", aspectRatio: "9:16", durationSec: 6, references: [img("a"), img("b")] });
    const create = calls.find((c) => c.method === "POST")!;
    expect(create.body.ratio).toBe("9:16");
    expect(create.body.duration).toBe(6);
    expect(create.body.content.map((x: any) => x.role ?? x.type)).toEqual(["text", "reference_image", "reference_image"]);
  });

  it("Seedance: a task rejected by content safety is a refusal", async () => {
    vi.stubGlobal("fetch", fakeFetch({ taskStatus: "failed" }));
    await expect(adapter().generateVideo({ prompt: "x", aspectRatio: "16:9", durationSec: 4 })).rejects.toBeInstanceOf(RefusalError);
  });

  it("has no text model", async () => {
    await expect(adapter().generateText({ system: "s", prompt: "p" })).rejects.toThrow(/no text model|image and video only/);
  });
});
