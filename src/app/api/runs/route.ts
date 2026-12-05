import { sql } from "drizzle-orm";
import { guard, ok } from "@/lib/api";
import { ensureBooted } from "@/lib/boot";
import { getDb } from "@/lib/db/client";
import { pipelines } from "@/lib/db/schema";
import { listRuns } from "@/lib/pipeline/repo";
import { createRun } from "@/lib/pipeline/service";
import { runRequestSchema } from "@/lib/schemas-run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = () =>
  guard(() => {
    ensureBooted();
    const counts = new Map(
      getDb()
        .select({ runId: pipelines.runId, n: sql<number>`count(*)` })
        .from(pipelines)
        .groupBy(pipelines.runId)
        .all()
        .map((r) => [r.runId, r.n]),
    );
    return ok(
      listRuns(100).map((r) => ({
        id: r.id,
        kind: r.kind,
        name: r.name,
        status: r.status,
        spendUsd: r.spendUsd,
        isDemo: r.isDemo === 1,
        createdAt: r.createdAt,
        finishedAt: r.finishedAt,
        pipelineCount: counts.get(r.id) ?? 0,
      })),
    );
  });

export const POST = (req: Request) =>
  guard(async () => {
    ensureBooted();
    const body = await req.json();
    const parsed = runRequestSchema.parse(body);
    // Mode A can take several briefs: one run per brief
    const briefIds: string[] = Array.isArray(body.briefIds) && body.briefIds.length ? body.briefIds : [parsed.briefId];
    const out = briefIds.map((briefId) => {
      const r = createRun({ ...parsed, briefId });
      return { runId: r.runId, totals: r.plan.totals };
    });
    return ok({ runIds: out.map((o) => o.runId), runId: out[0].runId, runs: out }, 201);
  });
