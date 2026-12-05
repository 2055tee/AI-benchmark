"use client";
import Link from "next/link";
import { useFetch, usd, when } from "@/lib/client";
import { EmptyState, ErrorBox, LoadingBlock, PageHeader, StatusBadge } from "@/components/ui";

export default function RunsPage() {
  const { data, error, loading, reload } = useFetch<any[]>("/api/runs");
  return (
    <>
      <PageHeader title="Runs" subtitle="Every run is stored in SQLite and resumes after a server restart." actions={<Link href="/pipeline" className="btn btn-primary">New pipeline run</Link>} />
      {error && <ErrorBox message={error} retry={reload} />}
      {loading && <LoadingBlock />}
      {data && data.length === 0 && <EmptyState title="No runs yet" body="Run a Stage Benchmark or build a pipeline, or load the demo from the Dashboard." action={<Link href="/" className="btn">Go to Dashboard</Link>} />}
      {data && data.length > 0 && (
        <div className="card overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="text-left text-xs uppercase text-muted"><tr><th className="px-4 py-3">Run</th><th className="px-4 py-3">Mode</th><th className="px-4 py-3">Status</th><th className="px-4 py-3">Pipelines</th><th className="px-4 py-3">Spend</th><th className="px-4 py-3">Started</th><th className="px-4 py-3" /></tr></thead>
            <tbody>
              {data.map((r) => (
                <tr key={r.id} className="border-t border-line hover:bg-panel2/50" data-testid="run-row">
                  <td className="px-4 py-3"><Link className="font-medium text-white hover:text-accent" href={`/runs/${r.id}`}>{r.name}</Link>{r.isDemo && <span className="chip ml-2 border-line text-muted">demo</span>}</td>
                  <td className="px-4 py-3 text-muted">{r.kind === "stage" ? "Stage" : "Pipeline"}</td>
                  <td className="px-4 py-3"><StatusBadge status={r.status} /></td>
                  <td className="px-4 py-3">{r.pipelineCount}</td>
                  <td className="px-4 py-3">{usd(r.spendUsd)}</td>
                  <td className="px-4 py-3 text-muted">{when(r.createdAt)}</td>
                  <td className="px-4 py-3 text-right"><Link className="btn btn-sm" href={`/compare?run=${r.id}`}>Compare</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
