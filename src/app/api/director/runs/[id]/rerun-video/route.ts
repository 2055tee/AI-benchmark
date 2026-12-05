import { z } from "zod";
import { guard, ok } from "@/lib/api";
import { ensureBooted } from "@/lib/boot";
import { rerunWithVideo } from "@/lib/director/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const body = z.object({ video: z.enum(["gemini", "bytedance"]), runCapUsd: z.number().positive().max(100).optional(), unit: z.enum(["shot", "scene"]).optional() });

/** New run with the same script, references and keyframes; only the shot breakdown and the clips are made again. */
export const POST = (req: Request, ctx: { params: Promise<{ id: string }> }) =>
  guard(async () => {
    ensureBooted();
    const b = body.parse(await req.json());
    return ok(rerunWithVideo((await ctx.params).id, b.video, b.runCapUsd, b.unit), 201);
  });
