import { guard, ok } from "@/lib/api";
import { ensureBooted } from "@/lib/boot";
import { createDirectorRun, listDirectorRuns } from "@/lib/director/service";
import { directorRequestSchema } from "../schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = () =>
  guard(() => {
    ensureBooted();
    return ok(listDirectorRuns());
  });

export const POST = (req: Request) =>
  guard(async () => {
    ensureBooted();
    return ok(createDirectorRun(directorRequestSchema.parse(await req.json())), 201);
  });
