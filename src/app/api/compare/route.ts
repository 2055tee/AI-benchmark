import { guard, ok } from "@/lib/api";
import { getComparePipelines, promptChecks, runPipelineIds } from "@/lib/pipeline/compare";
import { votesForPipelines } from "@/lib/stats/votes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (req: Request) =>
  guard(() => {
    const u = new URL(req.url);
    let ids = (u.searchParams.get("pipelines") ?? "").split(",").filter(Boolean);
    const run = u.searchParams.get("run");
    if (!ids.length && run) ids = runPipelineIds(run);
    ids = ids.slice(0, 6);
    const pls = getComparePipelines(ids);
    return ok({
      pipelines: pls,
      checks: promptChecks(pls),
      votes: votesForPipelines(ids).map((v) => ({ id: v.id, kind: v.kind, scope: v.scope, stage: v.stage, a: v.pipelineA, b: v.pipelineB, result: v.result, stars: v.stars })),
    });
  });
