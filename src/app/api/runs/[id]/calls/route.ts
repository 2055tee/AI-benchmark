import { desc, eq } from "drizzle-orm";
import { guard, ok } from "@/lib/api";
import { getDb } from "@/lib/db/client";
import { apiCalls } from "@/lib/db/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Redacted API call log for the debug drawer (secrets are scrubbed at write time). */
export const GET = (_req: Request, ctx: { params: Promise<{ id: string }> }) =>
  guard(async () => {
    const { id } = await ctx.params;
    return ok(getDb().select().from(apiCalls).where(eq(apiCalls.runId, id)).orderBy(desc(apiCalls.createdAt)).limit(200).all());
  });
