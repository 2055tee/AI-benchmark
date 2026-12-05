import { guard, ok } from "@/lib/api";
import { resetPrompt } from "@/lib/pipeline/prompts";
import type { StageId } from "@/config/capabilities";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (_req: Request, ctx: { params: Promise<{ stage: string }> }) =>
  guard(async () => ok(resetPrompt((await ctx.params).stage as StageId)));
