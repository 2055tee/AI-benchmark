import { eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { pipelines } from "@/lib/db/schema";
import { STAGE_ORDER, type StageId } from "@/config/capabilities";
import { sha } from "./compiler";
import { nodeArtifacts, getNode, nodeSummary, rootNode, staleSet, runNodes, getRun } from "./repo";
import type { CompiledPrompt } from "./types";

const parse = (s: string | null) => {
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

export function getComparePipelines(ids: string[]) {
  if (!ids.length) return [];
  const rows = getDb().select().from(pipelines).where(inArray(pipelines.id, ids)).all();
  const order = new Map(ids.map((id, i) => [id, i]));
  rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));

  const staleByRun = new Map<string, Set<string>>();
  return rows.map((p) => {
    const nodeMap = parse(p.nodeMap) as Record<string, string>;
    if (!staleByRun.has(p.runId)) staleByRun.set(p.runId, staleSet(runNodes(p.runId)));
    const stale = staleByRun.get(p.runId)!;
    const stages: Record<string, any> = {};
    let cost = 0;
    let time = 0;
    let allOk = true;
    for (const stage of STAGE_ORDER) {
      const id = nodeMap[stage];
      if (!id) continue;
      const node = getNode(id);
      if (!node) continue;
      const root = rootNode(node);
      const arts = nodeArtifacts(root.id).map((a) => ({ id: a.id, kind: a.kind, shotId: a.shotId, url: `/api/media/${a.path}`, mime: a.mime, meta: parse(a.meta) }));
      const prompts = (parse(node.prompts ?? root.prompts) as CompiledPrompt[] | null) ?? [];
      stages[stage] = {
        node: nodeSummary(node, stale.has(node.id)),
        output: parse(root.output),
        artifacts: arts,
        prompts: prompts.map((pr) => ({ shotId: pr.shotId, system: pr.system, text: pr.text, templateText: pr.templateText })),
        templateHash: prompts[0] ? sha(prompts[0].templateText) : null,
        promptHash: prompts.length ? sha(prompts.map((x) => x.text)) : null,
      };
      cost += node.costUsd ?? 0;
      time += node.latencyMs ?? 0;
      if (!["success", "reused"].includes(node.status)) allOk = false;
    }
    const run = getRun(p.runId);
    return {
      id: p.id,
      runId: p.runId,
      runKind: run?.kind,
      label: p.label,
      mode: p.mode,
      spec: parse(p.spec) as Record<string, string>,
      stages,
      totals: { costUsd: cost, latencyMs: time, complete: allOk },
    };
  });
}

/** Per stage: are the templates identical across the compared pipelines, and are the full prompts? Computed from stored data. */
export function promptChecks(pls: ReturnType<typeof getComparePipelines>) {
  const out: Record<string, { vendors: number; templateIdentical: boolean; promptIdentical: boolean; versionsIdentical: boolean; mixedModes: boolean }> = {};
  for (const stage of STAGE_ORDER as StageId[]) {
    const present = pls.map((p) => p.stages[stage]).filter(Boolean);
    if (present.length < 1) continue;
    const t = new Set(present.map((s) => s.templateHash));
    const f = new Set(present.map((s) => s.promptHash));
    const v = new Set(present.map((s) => s.node.promptVersion));
    const m = new Set(present.map((s) => s.node.mode));
    out[stage] = { vendors: present.length, templateIdentical: t.size === 1, promptIdentical: f.size === 1, versionsIdentical: v.size === 1, mixedModes: m.size > 1 };
  }
  return out;
}

export function runPipelineIds(runId: string): string[] {
  return getDb().select({ id: pipelines.id }).from(pipelines).where(eq(pipelines.runId, runId)).orderBy(pipelines.position).all().map((r) => r.id);
}
