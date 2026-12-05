import { z } from "zod";
import { guard, ok } from "@/lib/api";
import { castStars } from "@/lib/stats/votes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  scope: z.enum(["stage", "pipeline"]),
  stage: z.string().optional(),
  pipelineId: z.string(),
  stars: z.number().int().min(1).max(5),
});

export const POST = (req: Request) =>
  guard(async () => {
    castStars(schema.parse(await req.json()));
    return ok({ ok: true }, 201);
  });
