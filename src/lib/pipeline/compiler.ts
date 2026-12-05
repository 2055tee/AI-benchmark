import { createHash } from "node:crypto";
import type { StageId } from "@/config/capabilities";
import { STAGES, SYSTEM_PROMPT } from "./stages";
import { castLine, castOf, shotCast, tokensOf, type CastMember } from "./cast";
import { directionBlock } from "./direction";
import { locationOfShot, locationsOf, type Location } from "./locations";
import type { Brief, CompiledPrompt, PipelineMode, StyleSettings, UpstreamOutputs } from "./types";

export function sha(input: unknown): string {
  const s = typeof input === "string" ? input : JSON.stringify(input);
  return createHash("sha256").update(s).digest("hex");
}

/** Fill {{placeholders}}. Unknown placeholders are left visible so mistakes are obvious. */
export function renderTemplate(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (m, key: string) =>
    key in vars ? String(vars[key]) : m,
  );
}

export function templatePlaceholders(template: string): string[] {
  return [...template.matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)].map((m) => m[1]);
}

/** Effective brief-level values: the brief wins, the global style fills gaps. */
export function briefVars(brief: Brief, style: StyleSettings): Record<string, string | number> {
  return {
    product: brief.product,
    audience: brief.audience,
    tone: brief.tone || style.tone,
    durationSec: brief.durationSec || style.durationSec,
    aspectRatio: brief.aspectRatio || style.aspectRatio,
    brandNotes: brief.brandNotes || "none",
    visualStyle: style.visualStyle,
    extraInstructions: style.extraInstructions || "none",
  };
}

const pretty = (v: unknown) => (v === undefined ? "(not available)" : JSON.stringify(v, null, 2));

function byShot<T extends { shotId: string }>(block: any, shotId: string): T | undefined {
  return (block?.shots as T[] | undefined)?.find((s) => s.shotId === shotId);
}

export function shotIdsOf(upstream: UpstreamOutputs): string[] {
  const ids = (upstream.script?.shots as { id: string }[] | undefined)?.map((s) => s.id);
  return ids && ids.length ? ids : ["s1"];
}

function upstreamVars(upstream: UpstreamOutputs): Record<string, string> {
  return {
    script: pretty(upstream.script),
    character: pretty(upstream.character),
    scene: pretty(upstream.scene),
    actions: pretty(upstream.actions),
    lighting: pretty(upstream.lighting),
    camera: pretty(upstream.camera),
  };
}

/** Placeholders for one cast member (character sheet images are made one per cast member). */
function memberVars(c: CastMember | undefined): Record<string, string> {
  return {
    characterId: c?.id ?? "c1",
    characterName: c?.name ?? "the protagonist",
    characterRole: c?.role ?? "main",
    characterAppearance: c?.appearance ?? "",
    characterWardrobe: c?.wardrobe ?? "",
    characterTokens: c ? tokensOf(c) : "",
  };
}

/** Placeholders for one location (location masters are made one per location). */
function locationVars(l: Location | undefined): Record<string, string> {
  return { locationId: l?.id ?? "l1", locationName: l?.name ?? "the location", locationDescription: l?.description ?? "" };
}

function mediaVars(upstream: UpstreamOutputs, shotId: string | null): Record<string, string | number> {
  const sc = upstream.scene ?? {};
  const out: Record<string, string | number> = {
    timeOfDay: sc.timeOfDay ?? "",
    palette: (sc.palette ?? []).join(", "),
    props: (sc.props ?? []).join(", "),
    ...locationVars(locationsOf(sc, shotIdsOf(upstream))[0]),
    // default: the main character (c1); per-shot prompts replace characterTokens with the shot's cast
    ...memberVars(castOf(upstream.character)[0]),
    sceneText: `${sc.location ?? ""}; time of day ${sc.timeOfDay ?? ""}; mood ${sc.mood ?? ""}; palette ${(sc.palette ?? []).join(", ")}; props ${(sc.props ?? []).join(", ")}`,
  };
  if (shotId) {
    const shot = (upstream.script?.shots as any[] | undefined)?.find((s) => s.id === shotId);
    const a = byShot<any>(upstream.actions, shotId);
    const l = byShot<any>(upstream.lighting, shotId);
    const c = byShot<any>(upstream.camera, shotId);
    out.shotId = shotId;
    out.shotDescription = shot?.description ?? "";
    out.shotDurationSec = shot?.durationSec ?? 4;
    out.actionText = a ? `${a.action} (${a.blocking})` : "";
    out.lightingText = l ? `${l.setup}, key light ${l.keyLight}, ${l.colorTemp}, ${l.mood}` : "";
    out.cameraText = c ? `${c.angle}, ${c.lens}, ${c.movement}, ${c.framing}` : "";
    // only the people who are actually in this shot, each with their consistency tokens
    out.characterTokens = castLine(shotCast(upstream.character, upstream.actions, shotId));
    Object.assign(out, locationVars(locationOfShot(sc, shotId, shotIdsOf(upstream))));
  }
  return out;
}

/**
 * In directed mode, the stage's creative-direction block goes where the template puts
 * {{direction}}, or after the template when it has no such placeholder.
 */
function withDirection(stageId: StageId, template: string, text: string, brief: Brief, mode: PipelineMode): string {
  const block = mode === "directed" ? directionBlock(stageId, brief.direction) : "";
  if (/\{\{\s*direction\s*\}\}/.test(template)) return renderTemplate(text, { direction: block });
  return block ? `${text}\n\n${block}` : text;
}

/**
 * The ONE shared prompt compiler. There is no vendor parameter: every vendor gets exactly
 * the text this function returns for the same (stage, template, brief, style, upstream, mode).
 */
export function compileStagePrompts(
  stageId: StageId,
  template: string,
  brief: Brief,
  style: StyleSettings,
  upstream: UpstreamOutputs,
  mode: PipelineMode = "creative",
): CompiledPrompt[] {
  const def = STAGES[stageId];
  const base = { ...briefVars(brief, style), ...upstreamVars(upstream), ...mediaVars(upstream, null) };
  const render = (vars: Record<string, string | number>) => withDirection(stageId, template, renderTemplate(template, vars), brief, mode);
  if (def.perLocation) {
    const locs = locationsOf(upstream.scene, shotIdsOf(upstream));
    return (locs.length ? locs : [undefined]).map((l) => ({
      shotId: l?.id ?? null, // for per-location stages the item id is the location id
      system: SYSTEM_PROMPT,
      templateText: template,
      text: render({ ...base, ...locationVars(l) }),
    }));
  }
  if (def.perCharacter) {
    const cast = castOf(upstream.character);
    return (cast.length ? cast : [undefined]).map((c) => ({
      shotId: c?.id ?? null, // for per-character stages the item id is the cast member's id
      system: SYSTEM_PROMPT,
      templateText: template,
      text: render({ ...base, ...memberVars(c) }),
    }));
  }
  if (def.perShot) {
    return shotIdsOf(upstream).map((shotId) => ({
      shotId,
      system: SYSTEM_PROMPT,
      templateText: template,
      text: render({ ...base, ...mediaVars(upstream, shotId) }),
    }));
  }
  return [{ shotId: null, system: SYSTEM_PROMPT, templateText: template, text: render(base) }];
}
