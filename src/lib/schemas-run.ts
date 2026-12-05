import { z } from "zod";
import { STAGE_ORDER } from "@/config/capabilities";
import { VENDORS } from "@/config/models";
import type { RunRequest } from "@/lib/pipeline/service";

const stage = z.enum(STAGE_ORDER as [string, ...string[]]);
const vendor = z.enum(VENDORS as [string, ...string[]]);

export const runRequestSchema = z.object({
  kind: z.enum(["stage", "pipeline"]),
  name: z.string().max(200).optional(),
  briefId: z.string().min(1),
  specs: z.array(z.partialRecord(stage, vendor)).max(200).optional(),
  stage: stage.optional(),
  vendors: z.array(vendor).optional(),
  runCapUsd: z.coerce.number().optional(), // ignored: no spend cap any more
  maxPipelines: z.coerce.number().int().min(1).max(200).optional(),
  mode: z.enum(["creative", "directed", "both"]).optional(),
}) as unknown as z.ZodType<RunRequest>;
