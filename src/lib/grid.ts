import { spawnSync } from "node:child_process";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { mediaDir } from "@/lib/db/client";
import { findFfmpeg, mediaPath } from "@/lib/media";

/**
 * Product photos often arrive as one image with several views in a grid (e.g. 2 rows x 3 views).
 * Image and video models read such a sheet as several products, so it is split into one image per view.
 * Detection is free (ffmpeg + arithmetic, no AI): near each equal division of the image it looks for an
 * empty gap (plain background, top to bottom or side to side), cuts in the middle of it, and accepts the
 * split only when every cell holds one object near its centre. Each row may hold a different number of views.
 */

const N = 256; // the image is analysed as N x N grey pixels (squashed: only fractions of width/height matter)

/** One cell of a grid, as fractions (0..1) of the image's width and height. */
export interface Cell {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A sheet of views: rows top to bottom, each row split into its own number of equal cells (e.g. 3 views on top, 2 below). */
export interface Grid {
  /** views per row, top to bottom, e.g. [3, 2] */
  rows: number[];
  /** the cells in reading order (left to right, top to bottom) */
  cells: Cell[];
}

/** Edge strength per pixel: plain background (even a soft gradient) is near 0, an object's edges are high. */
export function edgeMap(gray: Uint8Array, n = N): Float32Array {
  const m = new Float32Array(n * n);
  for (let y = 0; y < n - 1; y++) {
    for (let x = 0; x < n - 1; x++) {
      const i = y * n + x;
      m[i] = Math.abs(gray[i + 1] - gray[i]) + Math.abs(gray[i + n] - gray[i]);
    }
  }
  return m;
}

/** The grid an edge map shows, or null when it is one picture. Pure function, so it is unit-tested. */
export function detectGridFromEdges(m: Float32Array, n = N): Grid | null {
  // mean edge strength of every column and row inside a box of the image
  const colProfile = (y0: number, y1: number) => {
    const p = new Float32Array(n);
    for (let y = y0; y < y1; y++) for (let x = 0; x < n - 1; x++) p[x] += m[y * n + x] / (y1 - y0);
    return p;
  };
  const rowProfile = new Float32Array(n);
  for (let y = 0; y < n - 1; y++) for (let x = 0; x < n - 1; x++) rowProfile[y] += m[y * n + x] / (n - 1);
  const whole = colProfile(0, n - 1);
  const sorted = [...whole, ...rowProfile].sort((a, b) => a - b);
  const busy = sorted[Math.floor(sorted.length * 0.9)];
  // a line between cells must be close to empty: well under the busy columns/rows, with a floor for JPEG noise
  const quiet = Math.max(1.5, busy * 0.12);
  const minGap = Math.max(2, Math.round(n * 0.012)); // an empty gap between views is at least this wide
  const reach = Math.round(n * 0.1); // sheets are not drawn exactly evenly: look this far from the equal division
  /** Where to cut `parts` views apart: the middle of the empty gap nearest each equal division; null when one is missing. */
  const cutsFor = (profile: Float32Array, parts: number): number[] | null => {
    const cuts = [0];
    for (let k = 1; k < parts; k++) {
      const at = Math.round((k * n) / parts);
      let bestCut = -1;
      let bestDist = Infinity;
      for (let i = Math.max(1, at - reach); i <= Math.min(n - 2, at + reach); ) {
        if (profile[i] > quiet) {
          i++;
          continue;
        }
        let j = i;
        while (j + 1 < n - 1 && profile[j + 1] <= quiet) j++;
        const mid = Math.round((i + j) / 2);
        if (j - i + 1 >= minGap && Math.abs(mid - at) < bestDist) {
          bestDist = Math.abs(mid - at);
          bestCut = Math.min(Math.max(mid, at - reach), at + reach);
        }
        i = j + 1;
      }
      if (bestCut < 0 || bestCut <= cuts[cuts.length - 1] + minGap) return null;
      cuts.push(bestCut);
    }
    cuts.push(n);
    return cuts;
  };

  let best: Grid | null = null;
  for (let rows = 1; rows <= 3; rows++) {
    const ys = cutsFor(rowProfile, rows);
    if (!ys) continue;
    // each row gets its own number of views: the most cells whose dividing gaps are empty and that each hold one centred object
    const perRow: number[] = [];
    const cells: Cell[] = [];
    const stats: CellStat[] = [];
    for (let r = 0; r < rows; r++) {
      const y0 = ys[r], y1 = Math.min(ys[r + 1], n - 1);
      const profile = colProfile(y0, y1);
      let pickXs: number[] | null = null;
      let pickStats: CellStat[] = [];
      for (let cols = 4; cols >= 1; cols--) {
        const xs = cutsFor(profile, cols);
        if (!xs) continue;
        const st = cellStats(m, n, y0, y1, xs, quiet, minGap);
        if (st && st.every(centred)) {
          pickXs = xs;
          pickStats = st;
          break;
        }
      }
      if (!pickXs) {
        perRow.length = 0;
        break;
      }
      perRow.push(pickXs.length - 1);
      stats.push(...pickStats);
      for (let c = 0; c < pickXs.length - 1; c++) cells.push({ x: pickXs[c] / n, y: ys[r] / n, w: (pickXs[c + 1] - pickXs[c]) / n, h: (ys[r + 1] - ys[r]) / n });
    }
    if (perRow.length !== rows || cells.length < 2 || (best && cells.length <= best.cells.length)) continue;
    const masses = stats.map((s) => s.mass);
    if (Math.min(...masses) < Math.max(...masses) / 4) continue; // one cell nearly empty: not a sheet of views
    best = { rows: perRow, cells };
  }
  return best;
}

interface CellStat {
  mass: number;
  /** centre of the cell's edges, as a fraction of the cell (0.5 = middle) */
  cx: number;
  cy: number;
}
const centred = (s: CellStat) => Math.abs(s.cx - 0.5) < 0.2 && Math.abs(s.cy - 0.5) < 0.25;

/**
 * Edge mass and its centre for each cell between the cuts `xs` in the band y0..y1.
 * null when a cell is empty or holds two things side by side (an empty gap inside its content).
 */
function cellStats(m: Float32Array, n: number, y0: number, y1: number, xs: number[], quiet: number, minGap: number): CellStat[] | null {
  const out: CellStat[] = [];
  for (let c = 0; c < xs.length - 1; c++) {
    const x0 = xs[c], x1 = Math.min(xs[c + 1], n - 1);
    let mass = 0, sx = 0, sy = 0;
    const col = new Float32Array(x1 - x0);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const v = m[y * n + x];
      col[x - x0] += v / (y1 - y0);
      if (v <= quiet * 2) continue; // ignore noise and soft gradients
      mass += v;
      sx += v * x;
      sy += v * y;
    }
    if (!mass) return null;
    // one object: between the first and last busy column there is no empty gap
    const busyCols = [...col.keys()].filter((i) => col[i] > quiet);
    let run = 0;
    for (let i = busyCols[0] ?? 0; i <= (busyCols.at(-1) ?? -1); i++) {
      run = col[i] > quiet ? 0 : run + 1;
      if (run >= minGap * 2) return null;
    }
    out.push({ mass, cx: (sx / mass - x0) / (x1 - x0), cy: (sy / mass - y0) / (y1 - y0) });
  }
  return out;
}

/** Reads an image in data/media as N x N grey pixels. */
function readGray(bin: string, name: string): Uint8Array | null {
  const r = spawnSync(bin, ["-hide_banner", "-loglevel", "error", "-i", mediaPath(name), "-vf", `scale=${N}:${N},format=gray`, "-frames:v", "1", "-f", "rawvideo", "-"], {
    timeout: 20_000,
    maxBuffer: N * N * 2,
    windowsHide: true,
  });
  return r.status === 0 && r.stdout?.length === N * N ? new Uint8Array(r.stdout) : null;
}

/** The grid of an uploaded image, or null (one picture, or ffmpeg missing). */
export function detectGrid(name: string): Grid | null {
  const bin = findFfmpeg();
  if (!bin) return null;
  const gray = readGray(bin, name);
  return gray ? detectGridFromEdges(edgeMap(gray)) : null;
}

/**
 * The cells of a sheet drawn as a known rows x cols grid (a storyboard): each cut snaps to the quietest line
 * (the white gutter between panel borders) near the equal division, or stays on the division when there is none.
 * Each cell is pulled in by `inset` (a fraction of the cell) so panel borders are left out. Pure, so it is unit-tested.
 */
export function knownGridFromEdges(m: Float32Array, rows: number, cols: number, n = N, inset = 0.02): Grid {
  const rowProfile = new Float32Array(n);
  const colProfile = new Float32Array(n);
  for (let y = 0; y < n - 1; y++)
    for (let x = 0; x < n - 1; x++) {
      rowProfile[y] += m[y * n + x];
      colProfile[x] += m[y * n + x];
    }
  const reach = Math.round(n * 0.06);
  const cuts = (profile: Float32Array, parts: number) => {
    const out = [0];
    for (let k = 1; k < parts; k++) {
      const at = Math.round((k * n) / parts);
      // the quietest line near the division; among equally quiet lines (a wide gutter) the middle one
      let min = Infinity;
      for (let i = at - reach; i <= at + reach; i++) min = Math.min(min, profile[i]);
      const quiet = [...Array(2 * reach + 1).keys()].map((d) => at - reach + d).filter((i) => profile[i] <= min * 1.05 + 1e-6);
      out.push(quiet.length ? quiet[Math.floor(quiet.length / 2)] : at);
    }
    out.push(n);
    return out;
  };
  const ys = cuts(rowProfile, rows);
  const xs = cuts(colProfile, cols);
  const cells: Cell[] = [];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const w = (xs[c + 1] - xs[c]) / n;
      const h = (ys[r + 1] - ys[r]) / n;
      cells.push({ x: xs[c] / n + w * inset, y: ys[r] / n + h * inset, w: w * (1 - 2 * inset), h: h * (1 - 2 * inset) });
    }
  return { rows: Array(rows).fill(cols), cells };
}

/** Cuts a storyboard sheet drawn as rows x cols panels into its first `count` panels (reading order). Returns media names. */
export function splitPanels(name: string, rows: number, cols: number, count: number): string[] {
  const bin = findFfmpeg();
  if (!bin) throw new Error("ffmpeg is not installed, so the storyboard could not be cut into panels");
  const gray = readGray(bin, name);
  const grid = gray ? knownGridFromEdges(edgeMap(gray), rows, cols) : knownGridFromEdges(new Float32Array(N * N), rows, cols);
  return splitGrid(name, { rows: grid.rows, cells: grid.cells.slice(0, count) });
}

/** Crops an image into its grid cells, row by row (left to right, top to bottom). Returns the new media names. */
export function splitGrid(name: string, grid: Grid): string[] {
  const bin = findFfmpeg();
  if (!bin) return [];
  const ext = path.extname(name) || ".png";
  const f = (v: number) => v.toFixed(5);
  return grid.cells.map((cell, i) => {
    const tile = `${randomUUID()}${ext}`;
    const crop = `crop=iw*${f(cell.w)}:ih*${f(cell.h)}:iw*${f(cell.x)}:ih*${f(cell.y)}`;
    const res = spawnSync(bin, ["-hide_banner", "-loglevel", "error", "-y", "-i", mediaPath(name), "-vf", crop, "-frames:v", "1", "-q:v", "2", path.join(mediaDir(), tile)], {
      timeout: 20_000,
      windowsHide: true,
    });
    if (res.status !== 0) throw new Error(`could not crop view ${i + 1}: ${String(res.stderr).slice(-200)}`);
    return tile;
  });
}
