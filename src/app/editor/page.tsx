"use client";
import Link from "next/link";
import { Scissors } from "lucide-react";
import { useFetch } from "@/lib/client";
import { EmptyState, ErrorBox, LoadingBlock, PageHeader } from "@/components/ui";

interface Row {
  id: string;
  name: string;
  finalPath: string | null;
  createdAt: number;
  edited: { updatedAt: number; renders: number } | null;
}

/** Picks the finished Director run to edit. */
export default function EditorIndex() {
  const { data, error, reload } = useFetch<{ runs: Row[] }>("/api/editor/runs");
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Video editor" subtitle="Post-production for a finished Director run: trim, reorder and swap takes, transitions, text, music and the sound mix. ffmpeg only: every render is $0." />
      {error && <ErrorBox message={error} retry={reload} />}
      {!data && !error && <LoadingBlock rows={3} />}
      {data && !data.runs.length && <EmptyState title="No finished runs yet" body="Finish a Director run first; its clips open here." />}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {data?.runs.map((r) => (
          <Link key={r.id} href={`/editor/${r.id}`} className="card group flex flex-col gap-2 p-3 transition hover:border-accent/60">
            {r.finalPath && <video src={`/api/media/${r.finalPath}#t=1`} preload="metadata" muted className="aspect-video w-full rounded-lg bg-black object-cover" />}
            <div className="flex items-start gap-2">
              <Scissors size={15} className="mt-0.5 shrink-0 text-accent" />
              <div className="min-w-0">
                <div className="truncate text-sm font-medium text-white group-hover:text-accent">{r.name}</div>
                <div className="text-xs text-muted">
                  {new Date(r.createdAt).toLocaleString()} · {r.edited ? `edited, ${r.edited.renders} render${r.edited.renders === 1 ? "" : "s"}` : "not edited yet"}
                </div>
              </div>
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}
