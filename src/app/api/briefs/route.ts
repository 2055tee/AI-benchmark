import { guard, ok } from "@/lib/api";
import { briefSchema } from "@/lib/schemas";
import { createBrief, listBriefs } from "@/lib/pipeline/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = () => guard(() => ok(listBriefs()));
export const POST = (req: Request) =>
  guard(async () => ok(createBrief(briefSchema.parse(await req.json())), 201));
