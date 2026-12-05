import { guard, ok } from "@/lib/api";
import { planRun } from "@/lib/pipeline/service";
import { runRequestSchema } from "@/lib/schemas-run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (req: Request) =>
  guard(async () => {
    const r = planRun(runRequestSchema.parse(await req.json()));
    return ok({ plan: r.plan, meta: r.meta, brief: r.brief });
  });
