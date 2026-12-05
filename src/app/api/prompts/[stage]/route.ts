import { z } from "zod";
import { guard, ok } from "@/lib/api";
import { styleSchema } from "@/lib/schemas";
import { savePrompt } from "@/lib/pipeline/prompts";
import { GLOBAL_STAGE } from "@/lib/pipeline/stages";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const PUT = (req: Request, ctx: { params: Promise<{ stage: string }> }) =>
  guard(async () => {
    const { stage } = await ctx.params;
    const body = await req.json();
    if (stage === GLOBAL_STAGE) return ok(savePrompt(stage, JSON.stringify(styleSchema.parse(body))));
    const content = z.string().min(10).max(8000).parse(body.content);
    return ok(savePrompt(stage, content));
  });
