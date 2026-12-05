import { guard, ok } from "@/lib/api";
import { ensureBooted } from "@/lib/boot";
import { planDirector } from "@/lib/director/service";
import { directorRequestSchema } from "../schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Cost estimate and mock status for a Director run, without starting it. */
export const POST = (req: Request) =>
  guard(async () => {
    ensureBooted();
    const p = planDirector(directorRequestSchema.parse(await req.json()));
    return ok({ estimate: p.estimate, config: p.cfg, mocked: p.mocked, monthly: p.monthly });
  });
