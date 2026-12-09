import { describe, expect, it } from "vitest";
import { detectGridFromEdges, edgeMap } from "@/lib/grid";

const N = 256;

/** A plain grey N x N picture with textured boxes (objects) at the given spots: [x, y, w, h] in pixels. */
function picture(boxes: [number, number, number, number][]): Uint8Array {
  const g = new Uint8Array(N * N).fill(60);
  for (const [x0, y0, w, h] of boxes)
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) g[y * N + x] = (x + y) % 6 < 3 ? 200 : 120;
  return g;
}
const detect = (boxes: [number, number, number, number][]) => detectGridFromEdges(edgeMap(picture(boxes)));

describe("product sheet grid detection", () => {
  it("finds a 2 x 3 sheet of views", () => {
    const boxes: [number, number, number, number][] = [];
    for (const y of [30, 158]) for (const x of [20, 105, 190]) boxes.push([x, y, 50, 70]);
    const g = detect(boxes);
    expect(g?.rows).toEqual([3, 3]);
    expect(g?.cells).toHaveLength(6);
  });

  it("finds rows with different numbers of views, unevenly spaced (3 on top, 2 below)", () => {
    const g = detect([
      [15, 30, 60, 50], [95, 30, 60, 50], [178, 30, 60, 50],
      [30, 160, 70, 60], [160, 160, 70, 60],
    ]);
    expect(g?.rows).toEqual([3, 2]);
  });

  it("leaves one product photo alone", () => {
    expect(detect([[70, 60, 120, 140]])).toBeNull();
  });

  it("leaves one product with an empty middle alone (headphones: two cups joined by a band)", () => {
    expect(detect([[60, 50, 140, 20], [60, 70, 25, 120], [175, 70, 25, 120]])).toBeNull();
  });

  it("does not cut a cell that would hold two objects side by side", () => {
    // three objects in a row: a 2-way split would put two of them in one cell
    const g = detect([[20, 90, 50, 70], [105, 90, 50, 70], [190, 90, 50, 70]]);
    expect(g?.rows).toEqual([3]);
  });
});

describe("storyboard sheet cutting", () => {
  it("snaps the cuts of a known grid to the white gutters, and insets each panel", async () => {
    const { knownGridFromEdges } = await import("@/lib/grid");
    const n = 256;
    const m = new Float32Array(n * n);
    // busy everywhere except a gutter at x 90-96 (not at the equal third, 85) and y 120-126
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) m[y * n + x] = (x >= 90 && x <= 96) || (y >= 120 && y <= 126) ? 0 : 10;
    const g = knownGridFromEdges(m, 2, 3, n, 0);
    expect(g.cells).toHaveLength(6);
    expect(Math.round(g.cells[1].x * n)).toBe(93);
    expect(Math.round(g.cells[3].y * n)).toBe(123);
    const inset = knownGridFromEdges(m, 1, 1, n, 0.02).cells[0];
    expect(inset.x).toBeCloseTo(0.02);
    expect(inset.w).toBeCloseTo(0.96);
  });
});
