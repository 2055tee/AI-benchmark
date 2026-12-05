import { describe, expect, it } from "vitest";
import { z } from "zod";
import { BaseAdapter, REPAIR_MARKER, SchemaError, withRetry } from "@/lib/providers/base";
import { ProviderError, type RawText, type StructuredRequest } from "@/lib/providers/types";

const schema = z.object({ title: z.string().min(1), n: z.number() });

class FakeAdapter extends BaseAdapter {
  vendor = "openai" as const;
  capabilities = { text: true, image: false, video: false };
  calls: string[] = [];
  constructor(private replies: string[]) {
    super({ mockResolver: () => false, retryBaseMs: 1 });
  }
  protected async rawText(): Promise<RawText> {
    throw new Error("unused");
  }
  protected async rawStructured(req: StructuredRequest): Promise<RawText> {
    this.calls.push(req.prompt);
    const text = this.replies[Math.min(this.calls.length - 1, this.replies.length - 1)];
    return { text, tokensIn: 10, tokensOut: 5 };
  }
  protected async rawImage(): Promise<never> {
    throw new Error("unused");
  }
  protected async rawVideo(): Promise<never> {
    throw new Error("unused");
  }
  async testConnection() {
    return { ok: true, message: "", latencyMs: 0 };
  }
}

const req = { system: "sys", prompt: "make it", schemaName: "x", stageId: "script" as const };

describe("structured output + repair retry", () => {
  it("valid first reply: one call, not repaired", async () => {
    const a = new FakeAdapter(['{"title":"hi","n":1}']);
    const r = await a.generateStructured(req, schema);
    expect(r.data).toEqual({ title: "hi", n: 1 });
    expect(a.calls).toHaveLength(1);
    expect(r.repaired).toBe(false);
  });

  it("invalid first reply triggers exactly one repair retry that includes the error", async () => {
    const a = new FakeAdapter(['{"title":"","n":"oops"}', '{"title":"fixed","n":2}']);
    const r = await a.generateStructured(req, schema);
    expect(a.calls).toHaveLength(2);
    expect(a.calls[1]).toContain(REPAIR_MARKER);
    expect(a.calls[1]).toContain("failed validation");
    expect(a.calls[1].startsWith(req.prompt)).toBe(true);
    expect(r.repaired).toBe(true);
    expect(r.data.title).toBe("fixed");
    expect(r.retries).toBeGreaterThanOrEqual(1);
    expect(r.tokensIn).toBe(20); // usage from both attempts is summed
  });

  it("non-JSON text is also repaired", async () => {
    const a = new FakeAdapter(["sorry, here you go: not json", '```json\n{"title":"ok","n":3}\n```']);
    const r = await a.generateStructured(req, schema);
    expect(r.data.n).toBe(3);
    expect(a.calls).toHaveLength(2);
  });

  it("still invalid after the repair: throws SchemaError and never retries a third time", async () => {
    const a = new FakeAdapter(["nope", "still nope"]);
    await expect(a.generateStructured(req, schema)).rejects.toBeInstanceOf(SchemaError);
    expect(a.calls).toHaveLength(2);
  });
});

describe("retry with jitter", () => {
  it("retries 429/5xx and gives up after max retries", async () => {
    let n = 0;
    const r = await withRetry(
      async () => {
        n++;
        if (n < 3) throw new ProviderError("busy", 429, true);
        return "done";
      },
      { baseMs: 1 },
    );
    expect(r.value).toBe("done");
    expect(r.retries).toBe(2);

    let m = 0;
    await expect(
      withRetry(
        async () => {
          m++;
          throw new ProviderError("down", 503, true);
        },
        { baseMs: 1, maxRetries: 2 },
      ),
    ).rejects.toThrow("down");
    expect(m).toBe(3);
  });

  it("does not retry a 400", async () => {
    let n = 0;
    await expect(
      withRetry(async () => {
        n++;
        throw Object.assign(new Error("bad request"), { status: 400 });
      }, { baseMs: 1 }),
    ).rejects.toThrow();
    expect(n).toBe(1);
  });
});
