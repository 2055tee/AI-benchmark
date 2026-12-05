import { guard } from "@/lib/api";
import { getComparePipelines, promptChecks, runPipelineIds } from "@/lib/pipeline/compare";
import { buildHtmlReport } from "@/lib/export";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (req: Request) =>
  guard(() => {
    const u = new URL(req.url);
    let ids = (u.searchParams.get("pipelines") ?? "").split(",").filter(Boolean);
    const run = u.searchParams.get("run");
    if (!ids.length && run) ids = runPipelineIds(run);
    const pls = getComparePipelines(ids.slice(0, 6));
    const checks = promptChecks(pls);
    const format = u.searchParams.get("format") === "html" ? "html" : "json";
    if (format === "html") {
      return new Response(buildHtmlReport(pls, checks, "AdPipe Bench comparison"), {
        headers: { "Content-Type": "text/html; charset=utf-8", "Content-Disposition": 'attachment; filename="adpipe-comparison.html"' },
      });
    }
    return new Response(JSON.stringify({ exportedAt: new Date().toISOString(), pipelines: pls, checks }, null, 2), {
      headers: { "Content-Type": "application/json", "Content-Disposition": 'attachment; filename="adpipe-comparison.json"' },
    });
  });
