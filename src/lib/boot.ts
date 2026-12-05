import { ensurePromptDefaults } from "@/lib/pipeline/prompts";
import { resumeInterrupted } from "@/lib/pipeline/runner";
import { seedBriefsIfEmpty } from "@/lib/pipeline/service";
import { resumeDirectorRuns } from "@/lib/director/runner";

const g = globalThis as unknown as { __adpipeBooted?: boolean };

/** Idempotent. Seeds defaults and resumes runs that were interrupted by a server restart. */
export function ensureBooted() {
  if (g.__adpipeBooted) return;
  g.__adpipeBooted = true;
  try {
    ensurePromptDefaults();
    seedBriefsIfEmpty();
    const resumed = resumeInterrupted();
    if (resumed.length) console.log(`[boot] resumed ${resumed.length} interrupted run(s)`);
    const director = resumeDirectorRuns();
    if (director.length) console.log(`[boot] resumed ${director.length} interrupted Director run(s)`);
  } catch (e) {
    g.__adpipeBooted = false;
    console.error("[boot] failed", e);
  }
}
