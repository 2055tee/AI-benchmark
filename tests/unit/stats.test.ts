import { describe, expect, it } from "vitest";
import { BudgetGuard } from "@/lib/pipeline/budget";
import { ELO_START, computeRatings, eloUpdate, expectedScore } from "@/lib/stats/elo";

describe("Elo", () => {
  it("expected score is 0.5 for equal ratings and sums to 1", () => {
    expect(expectedScore(1500, 1500)).toBeCloseTo(0.5);
    expect(expectedScore(1600, 1400) + expectedScore(1400, 1600)).toBeCloseTo(1);
  });

  it("a win between equals moves +16 / -16 with K=32", () => {
    const [a, b] = eloUpdate(1500, 1500, 1);
    expect(a).toBeCloseTo(1516);
    expect(b).toBeCloseTo(1484);
  });

  it("a tie between equals changes nothing; an upset moves more points", () => {
    const [a, b] = eloUpdate(1500, 1500, 0.5);
    expect(a).toBeCloseTo(1500);
    expect(b).toBeCloseTo(1500);
    const [low] = eloUpdate(1400, 1600, 1);
    expect(low - 1400).toBeGreaterThan(16);
  });

  it("computes ratings, win rate and the low-data flag", () => {
    const votes = [
      { entityA: "openai", entityB: "gemini", result: "a" as const },
      { entityA: "openai", entityB: "gemini", result: "a" as const },
      { entityA: "gemini", entityB: "openai", result: "tie" as const },
    ];
    const r = computeRatings(votes);
    const openai = r.find((x) => x.entity === "openai")!;
    const gemini = r.find((x) => x.entity === "gemini")!;
    expect(openai.wins).toBe(2);
    expect(openai.ties).toBe(1);
    expect(openai.winRate).toBeCloseTo(2.5 / 3);
    expect(openai.elo).toBeGreaterThan(ELO_START);
    expect(gemini.elo).toBeLessThan(ELO_START);
    expect(openai.votes).toBe(3);
    expect(openai.lowData).toBe(true); // fewer than 5 votes
    expect(r[0].entity).toBe("openai");
  });

  it("flags low data below 5 votes and clears it at 5", () => {
    const mk = (n: number) => Array.from({ length: n }, () => ({ entityA: "a", entityB: "b", result: "a" as const }));
    expect(computeRatings(mk(4)).every((x) => x.lowData)).toBe(true);
    expect(computeRatings(mk(5)).every((x) => !x.lowData)).toBe(true);
  });
});

describe("vote skipping is excluded from all stats", () => {
  it("skip votes change nothing", () => {
    const base = [{ entityA: "openai", entityB: "gemini", result: "a" as const }];
    const withSkips = [...base, ...Array.from({ length: 10 }, () => ({ entityA: "openai", entityB: "gemini", result: "skip" as const }))];
    expect(computeRatings(withSkips)).toEqual(computeRatings(base));
    const r = computeRatings(withSkips);
    expect(r.find((x) => x.entity === "openai")!.votes).toBe(1);
  });

  it("an only-skips history yields no win rate", () => {
    const r = computeRatings([{ entityA: "a", entityB: "b", result: "skip" }], ["a", "b"]);
    expect(r.every((x) => x.winRate === null && x.votes === 0 && x.elo === ELO_START)).toBe(true);
  });

  it("both-bad counts as a vote but does not move Elo or win rate", () => {
    const r = computeRatings([{ entityA: "a", entityB: "b", result: "both_bad" }]);
    for (const x of r) {
      expect(x.elo).toBe(ELO_START);
      expect(x.winRate).toBeNull();
      expect(x.bothBad).toBe(1);
      expect(x.votes).toBe(1);
    }
  });
});

describe("budget guard", () => {
  it("aborts when an estimate would exceed the run cap", () => {
    const g = new BudgetGuard({ runCapUsd: 1 });
    expect(g.allow(0.4)).toBe(true);
    g.record(0.4, 0.4);
    expect(g.allow(0.5)).toBe(true);
    g.record(0.5, 0.5);
    expect(g.aborted).toBe(false);
    expect(g.allow(0.2)).toBe(false);
    expect(g.aborted).toBe(true);
    expect(g.reason).toMatch(/Budget guard/);
    expect(g.allow(0.0001)).toBe(false); // stays aborted
  });

  it("reserves budget for in-flight work so parallel nodes cannot overshoot together", () => {
    const g = new BudgetGuard({ runCapUsd: 1 });
    expect(g.allow(0.6)).toBe(true); // in flight
    expect(g.allow(0.6)).toBe(false); // would exceed with the reservation counted
    expect(g.aborted).toBe(true);
    const h = new BudgetGuard({ runCapUsd: 1 });
    h.allow(0.6);
    h.release(0.6); // failed work frees its reservation
    expect(h.allow(0.9)).toBe(true);
  });

  it("aborts when actual spend overshoots", () => {
    const g = new BudgetGuard({ runCapUsd: 1 });
    g.record(1.5);
    expect(g.aborted).toBe(true);
  });

  it("monthly budget only constrains real spend", () => {
    const real = new BudgetGuard({ runCapUsd: 100, monthlyBudgetUsd: 20, monthlySpentUsd: 19.5, real: true });
    expect(real.cap).toBeCloseTo(0.5);
    expect(real.allow(1)).toBe(false);
    const mock = new BudgetGuard({ runCapUsd: 100, monthlyBudgetUsd: 20, monthlySpentUsd: 19.5, real: false });
    expect(mock.cap).toBe(100);
    expect(mock.allow(1)).toBe(true);
  });
});
