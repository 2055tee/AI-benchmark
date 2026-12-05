import { guard, ok } from "@/lib/api";
import { STAGE_LIST, STAGES } from "@/lib/pipeline/stages";
import { getCurrentVersion, getStyle, hasActiveRun, listVersions } from "@/lib/pipeline/prompts";
import { CAPABILITY_MATRIX } from "@/config/capabilities";
import { GLOBAL_STAGE } from "@/lib/pipeline/stages";
import { SYSTEM_PROMPT } from "@/lib/pipeline/stages";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = () =>
  guard(() => {
    const stages = STAGE_LIST.map((s) => {
      const cur = getCurrentVersion(s.id);
      return {
        id: s.id,
        index: s.index,
        name: s.name,
        kind: s.kind,
        vendors: CAPABILITY_MATRIX[s.id].vendors,
        template: cur.content,
        version: cur.version,
        isDefault: cur.content === STAGES[s.id].defaultTemplate,
        history: listVersions(s.id).map((v) => ({ version: v.version, createdAt: v.createdAt })),
      };
    });
    const style = getStyle();
    return ok({ stages, style: style.style, styleVersion: style.version, locked: hasActiveRun(), systemPrompt: SYSTEM_PROMPT, globalKey: GLOBAL_STAGE });
  });
