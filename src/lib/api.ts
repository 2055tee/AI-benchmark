import { NextResponse } from "next/server";
import { PlanError } from "@/lib/pipeline/planner";
import { RunInProgressError } from "@/lib/pipeline/prompts";
import { VoteError } from "@/lib/stats/votes";
import { ZodError } from "zod";

export function ok(data: unknown, init?: number) {
  return NextResponse.json(data, { status: init ?? 200, headers: { "Cache-Control": "no-store" } });
}

export function fail(err: unknown) {
  if (err instanceof PlanError || err instanceof VoteError) return NextResponse.json({ error: err.message }, { status: 400 });
  if (err instanceof RunInProgressError) return NextResponse.json({ error: err.message, code: "RUN_IN_PROGRESS" }, { status: 409 });
  if (err instanceof ZodError) return NextResponse.json({ error: "Invalid input", issues: err.issues }, { status: 400 });
  const msg = err instanceof Error ? err.message : String(err);
  console.error("[api]", err);
  return NextResponse.json({ error: msg }, { status: 500 });
}

export async function guard(fn: () => Promise<Response> | Response): Promise<Response> {
  try {
    return await fn();
  } catch (e) {
    return fail(e);
  }
}
