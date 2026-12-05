import { guard, ok } from "@/lib/api";
import { addNote } from "@/lib/director/service";
import { noteSchema } from "../../../schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (req: Request, ctx: { params: Promise<{ id: string }> }) =>
  guard(async () => ok(addNote((await ctx.params).id, noteSchema.parse(await req.json())), 201));
