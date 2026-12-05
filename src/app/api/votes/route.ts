import { z } from "zod";
import { guard, ok } from "@/lib/api";
import { castVote } from "@/lib/stats/votes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  scope: z.enum(["stage", "pipeline"]),
  stage: z.string().optional(),
  pipelineA: z.string(),
  pipelineB: z.string(),
  result: z.enum(["a", "b", "tie", "both_bad", "skip"]),
});

export const POST = (req: Request) =>
  guard(async () => {
    const r = castVote(schema.parse(await req.json()));
    return ok({ ok: true, ...r }, 201);
  });
