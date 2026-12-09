"use client";
import { useParams } from "next/navigation";
import { useFetch } from "@/lib/client";
import { ErrorBox, LoadingBlock } from "@/components/ui";
import { VideoEditor, type EditorData } from "@/components/video-editor";

export default function EditorPage() {
  const { runId } = useParams<{ runId: string }>();
  const { data, error, reload } = useFetch<EditorData>(`/api/editor/${runId}`, [runId]);
  if (error) return <ErrorBox message={error} retry={reload} />;
  if (!data) return <LoadingBlock rows={4} />;
  // keyed by run: a different run starts a fresh editor (its own undo history)
  return <VideoEditor key={runId} runId={runId} initial={data} />;
}
