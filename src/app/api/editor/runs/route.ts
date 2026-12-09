import { guard, ok } from "@/lib/api";
import { ensureBooted } from "@/lib/boot";
import { editableRuns } from "@/lib/editor/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Finished Director runs that can be opened in the video editor. */
export const GET = () =>
  guard(async () => {
    ensureBooted();
    return ok({ runs: editableRuns() });
  });
