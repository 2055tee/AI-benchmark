import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { pipelines, stageNodes, votes } from "@/lib/db/schema";
import { STAGE_ORDER, eligibleVendors, type StageId } from "@/config/capabilities";
import { VENDOR_LABEL, type Vendor } from "@/config/models";
import { computeRatings, type VoteResult } from "./elo";

const RESULTS: VoteResult[] = ["a", "b", "tie", "both_bad", "skip"];

function pipelineRow(id: string) {
  return getDb().select().from(pipelines).where(eq(pipelines.id, id)).get();
}

function vendorAt(pipelineId: string, stage: string): Vendor | null {
  const p = pipelineRow(pipelineId);
  if (!p) return null;
  const nodeId = (JSON.parse(p.nodeMap) as Record<string, string>)[stage];
  if (!nodeId) return null;
  const n = getDb().select().from(stageNodes).where(eq(stageNodes.id, nodeId)).get();
  return (n?.vendor as Vendor) ?? null;
}

export interface CastVoteInput {
  scope: "stage" | "pipeline";
  stage?: string;
  pipelineA: string;
  pipelineB: string;
  result: VoteResult;
}

export class VoteError extends Error {}

/** Entities are derived server-side from the stored pipelines, never trusted from the client. */
export function castVote(input: CastVoteInput) {
  if (!RESULTS.includes(input.result)) throw new VoteError("Invalid result");
  const a = pipelineRow(input.pipelineA);
  const b = pipelineRow(input.pipelineB);
  if (!a || !b) throw new VoteError("Pipeline not found");
  let entityA: string;
  let entityB: string;
  if (input.scope === "stage") {
    if (!input.stage) throw new VoteError("stage required");
    const va = vendorAt(a.id, input.stage);
    const vb = vendorAt(b.id, input.stage);
    if (!va || !vb) throw new VoteError("Both pipelines need a result for this stage");
    entityA = va;
    entityB = vb;
  } else {
    entityA = a.label;
    entityB = b.label;
  }
  const id = randomUUID();
  getDb()
    .insert(votes)
    .values({ id, kind: "ab", scope: input.scope, stage: input.stage ?? null, runId: a.runId, entityA, entityB, pipelineA: a.id, pipelineB: b.id, result: input.result, createdAt: Date.now() })
    .run();
  return { id, entityA, entityB };
}

export function castStars(input: { scope: "stage" | "pipeline"; stage?: string; pipelineId: string; stars: number }) {
  if (!(input.stars >= 1 && input.stars <= 5)) throw new VoteError("stars must be 1-5");
  const p = pipelineRow(input.pipelineId);
  if (!p) throw new VoteError("Pipeline not found");
  const entity = input.scope === "stage" ? vendorAt(p.id, input.stage ?? "") : p.label;
  if (!entity) throw new VoteError("No result for that stage");
  getDb()
    .insert(votes)
    .values({ id: randomUUID(), kind: "stars", scope: input.scope, stage: input.stage ?? null, runId: p.runId, entityA: entity, pipelineA: p.id, stars: Math.round(input.stars), createdAt: Date.now() })
    .run();
}

export function voteCounts() {
  const all = getDb().select().from(votes).all();
  return { total: all.filter((v) => v.kind === "ab" && v.result !== "skip").length, skipped: all.filter((v) => v.result === "skip").length, stars: all.filter((v) => v.kind === "stars").length };
}

interface CostLatency {
  costs: number[];
  latencies: number[];
}

function nodeStats(): Map<string, CostLatency> {
  // average cost/latency per "vendor|stage", from nodes that really executed (reused copies excluded)
  const rows = getDb().select().from(stageNodes).where(eq(stageNodes.status, "success")).all();
  const m = new Map<string, CostLatency>();
  for (const r of rows) {
    const k = `${r.vendor}|${r.stage}`;
    const e = m.get(k) ?? { costs: [], latencies: [] };
    e.costs.push(r.costUsd);
    if (r.latencyMs != null) e.latencies.push(r.latencyMs);
    m.set(k, e);
  }
  return m;
}
const avg = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);

export function leaderboard() {
  const all = getDb().select().from(votes).all();
  const ab = all.filter((v) => v.kind === "ab");
  const stars = all.filter((v) => v.kind === "stars");
  const ns = nodeStats();

  const starAvg = (scope: string, stage: string | null, entity: string) => {
    const s = stars.filter((x) => x.scope === scope && (x.stage ?? null) === stage && x.entityA === entity).map((x) => x.stars!);
    return { avg: avg(s), n: s.length };
  };

  const stages = STAGE_ORDER.map((stage) => {
    const vendors = eligibleVendors(stage);
    const votesHere = ab.filter((v) => v.scope === "stage" && v.stage === stage).map((v) => ({ entityA: v.entityA, entityB: v.entityB!, result: v.result as VoteResult }));
    const ratings = computeRatings(votesHere, vendors);
    return {
      stage,
      totalVotes: votesHere.filter((v) => v.result !== "skip").length,
      rows: ratings.map((r) => {
        const s = ns.get(`${r.entity}|${stage}`);
        const st = starAvg("stage", stage, r.entity);
        return { ...r, label: VENDOR_LABEL[r.entity as Vendor] ?? r.entity, avgCostUsd: avg(s?.costs ?? []), avgLatencyMs: avg(s?.latencies ?? []), avgStars: st.avg, starVotes: st.n };
      }),
    };
  });

  // pipeline-level
  const pv = ab.filter((v) => v.scope === "pipeline").map((v) => ({ entityA: v.entityA, entityB: v.entityB!, result: v.result as VoteResult }));
  const pRatings = computeRatings(pv);
  const pipeRows = getDb().select().from(pipelines).all();
  const nodesById = new Map(getDb().select().from(stageNodes).all().map((n) => [n.id, n]));
  const byLabel = new Map<string, { costs: number[]; times: number[] }>();
  for (const p of pipeRows) {
    const map = JSON.parse(p.nodeMap) as Record<string, string>;
    const ns2 = Object.values(map).map((id) => nodesById.get(id)).filter(Boolean) as (typeof stageNodes.$inferSelect)[];
    if (!ns2.length || ns2.some((n) => !["success", "reused"].includes(n.status))) continue;
    const e = byLabel.get(p.label) ?? { costs: [], times: [] };
    e.costs.push(ns2.reduce((a, n) => a + n.costUsd, 0));
    e.times.push(ns2.reduce((a, n) => a + (n.latencyMs ?? 0), 0));
    byLabel.set(p.label, e);
  }
  const labels = new Set([...byLabel.keys(), ...pRatings.map((r) => r.entity)]);
  const pipelineRows = computeRatings(pv, [...labels]).map((r) => {
    const s = byLabel.get(r.entity);
    const st = starAvg("pipeline", null, r.entity);
    return { ...r, label: r.entity, avgCostUsd: avg(s?.costs ?? []), avgLatencyMs: avg(s?.times ?? []), avgStars: st.avg, starVotes: st.n };
  });

  return { stages, pipelines: pipelineRows, counts: voteCounts() };
}

/** "Best of mix": per stage, the vendor with the highest Elo (needs >=1 vote); otherwise the first eligible. */
export function bestOfMix(): Partial<Record<StageId, Vendor>> {
  const lb = leaderboard();
  const spec: Partial<Record<StageId, Vendor>> = {};
  for (const s of lb.stages) {
    const withVotes = s.rows.filter((r) => r.votes > 0);
    spec[s.stage] = ((withVotes[0] ?? s.rows[0])?.entity ?? eligibleVendors(s.stage)[0]) as Vendor;
  }
  return spec;
}

export function votesForRun(runId: string) {
  return getDb().select().from(votes).where(eq(votes.runId, runId)).all();
}
export function votesForPipelines(ids: string[]) {
  if (!ids.length) return [];
  return getDb().select().from(votes).where(and(inArray(votes.pipelineA, ids))).all();
}
