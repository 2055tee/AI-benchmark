import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { artifacts, directorSteps, pipelines, runs, stageNodes } from "@/lib/db/schema";
import { computeStale } from "./planner";
import { getCurrentVersions } from "./prompts";

export type NodeRow = typeof stageNodes.$inferSelect;
export type RunRow = typeof runs.$inferSelect;

export function getRun(runId: string): RunRow | undefined {
  return getDb().select().from(runs).where(eq(runs.id, runId)).get();
}

export function getNode(nodeId: string): NodeRow | undefined {
  return getDb().select().from(stageNodes).where(eq(stageNodes.id, nodeId)).get();
}

export function runNodes(runId: string): NodeRow[] {
  return getDb().select().from(stageNodes).where(eq(stageNodes.runId, runId)).all();
}

export function updateNode(nodeId: string, patch: Partial<typeof stageNodes.$inferInsert>) {
  getDb().update(stageNodes).set(patch).where(eq(stageNodes.id, nodeId)).run();
}

export function updateRun(runId: string, patch: Partial<typeof runs.$inferInsert>) {
  getDb().update(runs).set(patch).where(eq(runs.id, runId)).run();
}

/** Follow `reusedFromNodeId` to the node that actually holds the output/artifacts. */
export function rootNode(node: NodeRow): NodeRow {
  let cur = node;
  for (let i = 0; i < 10 && cur.reusedFromNodeId; i++) {
    const next = getNode(cur.reusedFromNodeId);
    if (!next) break;
    cur = next;
  }
  return cur;
}

export function nodeArtifacts(nodeId: string) {
  return getDb().select().from(artifacts).where(eq(artifacts.nodeId, nodeId)).all();
}

/** Real (non-mock) spend this calendar month, excluding reused nodes. */
export function monthlyRealSpend(): number {
  const d = new Date();
  const start = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  const row = getDb()
    .select({ total: sql<number>`coalesce(sum(${stageNodes.costUsd}),0)` })
    .from(stageNodes)
    .innerJoin(runs, eq(runs.id, stageNodes.runId))
    .where(and(eq(stageNodes.isMock, 0), ne(stageNodes.status, "reused"), sql`${runs.createdAt} >= ${start}`))
    .get();
  return (row?.total ?? 0) + directorSpendSince(start, false);
}

/** Spend of Director-pipeline steps since `start` (real or simulated). */
function directorSpendSince(start: number, mock: boolean): number {
  const row = getDb()
    .select({ total: sql<number>`coalesce(sum(${directorSteps.costUsd}),0)` })
    .from(directorSteps)
    .where(and(eq(directorSteps.isMock, mock ? 1 : 0), sql`${directorSteps.createdAt} >= ${start}`))
    .get();
  return row?.total ?? 0;
}

export function monthlySimulatedSpend(): number {
  const d = new Date();
  const start = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  const row = getDb()
    .select({ total: sql<number>`coalesce(sum(${stageNodes.costUsd}),0)` })
    .from(stageNodes)
    .innerJoin(runs, eq(runs.id, stageNodes.runId))
    .where(and(eq(stageNodes.isMock, 1), ne(stageNodes.status, "reused"), sql`${runs.createdAt} >= ${start}`))
    .get();
  return (row?.total ?? 0) + directorSpendSince(start, true);
}

export function cachedKeysFor(keys: string[]): Map<string, NodeRow> {
  const out = new Map<string, NodeRow>();
  if (!keys.length) return out;
  const rows = getDb().select().from(stageNodes).where(and(inArray(stageNodes.key, keys), eq(stageNodes.status, "success"))).all();
  for (const r of rows) if (!out.has(r.key)) out.set(r.key, r);
  return out;
}

export function listRuns(limit = 50) {
  return getDb().select().from(runs).orderBy(desc(runs.createdAt)).limit(limit).all();
}

const safeParse = (s: string | null) => {
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

export function nodeSummary(n: NodeRow, stale: boolean) {
  return {
    id: n.id,
    stage: n.stage,
    vendor: n.vendor,
    model: n.model,
    status: n.status,
    reused: n.status === "reused",
    reusedFromNodeId: n.reusedFromNodeId,
    stale,
    error: n.error,
    deps: safeParse(n.deps) as string[],
    latencyMs: n.latencyMs,
    ttftMs: n.ttftMs,
    tokensIn: n.tokensIn,
    tokensOut: n.tokensOut,
    costUsd: n.costUsd,
    retries: n.retries,
    schemaValid: n.schemaValid === null ? null : n.schemaValid === 1,
    isMock: n.isMock === 1,
    promptVersion: n.promptVersion,
    mode: n.mode,
    startedAt: n.startedAt,
    finishedAt: n.finishedAt,
  };
}

export function staleSet(nodes: NodeRow[]): Set<string> {
  const cur = getCurrentVersions();
  return computeStale(
    nodes.map((n) => ({ id: n.id, stage: n.stage, promptVersion: n.promptVersion, styleVersion: n.styleVersion, deps: safeParse(n.deps) ?? [] })),
    cur,
  );
}

export function runSnapshot(runId: string) {
  const run = getRun(runId);
  if (!run) return null;
  const nodes = runNodes(runId);
  const stale = staleSet(nodes);
  const pls = getDb().select().from(pipelines).where(eq(pipelines.runId, runId)).orderBy(pipelines.position).all();
  const counts: Record<string, number> = {};
  for (const n of nodes) counts[n.status] = (counts[n.status] ?? 0) + 1;
  return {
    run: {
      id: run.id,
      kind: run.kind,
      name: run.name,
      status: run.status,
      briefId: run.briefId,
      brief: safeParse(run.briefSnapshot),
      config: safeParse(run.config),
      estimate: safeParse(run.estimate),
      spendUsd: run.spendUsd,
      isDemo: run.isDemo === 1,
      createdAt: run.createdAt,
      finishedAt: run.finishedAt,
    },
    pipelines: pls.map((p) => ({ id: p.id, label: p.label, mode: p.mode, spec: safeParse(p.spec), nodeMap: safeParse(p.nodeMap) as Record<string, string> })),
    nodes: nodes.map((n) => nodeSummary(n, stale.has(n.id))),
    media: runMedia(nodes),
    counts,
  };
}

export interface MediaItem {
  id: string;
  kind: string; // image | video | video_final
  shotId: string | null; // shot id, cast id ("c1") or location id ("l1") depending on the stage
  url: string;
  label: string | null;
}

/**
 * Generated images and videos per node, for live previews. Reused nodes show the media of the
 * node they were reused from. One query for the whole run.
 */
export function runMedia(nodes: NodeRow[]): Record<string, MediaItem[]> {
  const rootOf = new Map<string, string>();
  for (const n of nodes) rootOf.set(n.id, n.reusedFromNodeId ? rootNode(n).id : n.id);
  const roots = [...new Set(rootOf.values())];
  if (!roots.length) return {};
  const rows = getDb().select().from(artifacts).where(inArray(artifacts.nodeId, roots)).orderBy(artifacts.createdAt).all();
  const byRoot = new Map<string, MediaItem[]>();
  for (const a of rows) {
    const meta = safeParse(a.meta) as { label?: string } | null;
    const list = byRoot.get(a.nodeId) ?? [];
    list.push({ id: a.id, kind: a.kind, shotId: a.shotId, url: `/api/media/${a.path}`, label: meta?.label ?? null });
    byRoot.set(a.nodeId, list);
  }
  // finished order varies; show items in shot / cast / location order, final video first
  const rank = (m: MediaItem) => (m.kind === "video_final" ? "0" : "1" + (m.shotId ?? "").padStart(4, "0"));
  for (const list of byRoot.values()) list.sort((x, y) => rank(x).localeCompare(rank(y), undefined, { numeric: true }));
  const out: Record<string, MediaItem[]> = {};
  for (const n of nodes) {
    const list = byRoot.get(rootOf.get(n.id)!);
    if (list) out[n.id] = list;
  }
  return out;
}
