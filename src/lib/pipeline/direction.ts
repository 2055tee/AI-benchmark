import type { StageId } from "@/config/capabilities";
import type { CreativeDirection, PipelineMode } from "./types";

/**
 * Creative direction: optional, detailed instructions the user writes per topic.
 * In "directed" mode each text stage receives the fields relevant to it, and that stage's
 * vendor turns them into its structured output (which then becomes the image/video prompts).
 * The block is vendor-independent, like every other part of the prompt.
 */
export const DIRECTION_FIELDS: { key: keyof CreativeDirection; label: string; hint: string }[] = [
  { key: "story", label: "What the ad is about", hint: "The idea, message and story arc. E.g. a tired runner rediscovers the joy of the morning run." },
  { key: "hero", label: "Hero / character", hint: "Who is on screen: age, look, hair, wardrobe, personality." },
  { key: "setting", label: "Setting / location", hint: "Where and when: place, time of day, weather, props, colour palette." },
  { key: "storyboard", label: "Storyboard", hint: "Shot by shot. E.g. Shot 1 (3s): close-up of laces being tied… Shot 2 (4s): …" },
  { key: "lighting", label: "Lighting", hint: "Mood and light per scene or shot: key light, colour temperature, contrast." },
  { key: "camera", label: "Camera", hint: "Angles, lenses, movement, framing." },
];

export const DIRECTION_MAX_CHARS = 4000;

/** Which direction fields each text stage receives. Media stages get direction through their upstream text stages. */
export const DIRECTION_FOR_STAGE: Partial<Record<StageId, (keyof CreativeDirection)[]>> = {
  script: ["story", "storyboard", "hero", "setting"],
  character: ["hero", "story"],
  scene: ["setting", "story"],
  actions: ["storyboard", "hero"],
  lighting: ["lighting", "setting"],
  camera: ["camera", "storyboard"],
};

export const EMPTY_DIRECTION: CreativeDirection = { story: "", hero: "", setting: "", storyboard: "", lighting: "", camera: "" };

export function normalizeDirection(d: unknown): CreativeDirection {
  const src = (d && typeof d === "object" ? d : {}) as Record<string, unknown>;
  const out = { ...EMPTY_DIRECTION };
  for (const f of DIRECTION_FIELDS) out[f.key] = typeof src[f.key] === "string" ? (src[f.key] as string).trim() : "";
  return out;
}

export function hasDirection(d: CreativeDirection | undefined): boolean {
  return !!d && DIRECTION_FIELDS.some((f) => !!d[f.key]?.trim());
}

/** The non-empty direction fields for a stage, in display order. */
export function directionEntriesFor(stage: StageId, d: CreativeDirection | undefined): { label: string; text: string }[] {
  const keys = DIRECTION_FOR_STAGE[stage];
  if (!keys || !d) return [];
  return DIRECTION_FIELDS.filter((f) => keys.includes(f.key) && d[f.key]?.trim()).map((f) => ({ label: f.label, text: d[f.key].trim() }));
}

/**
 * A stage node is effectively "directed" only when it receives at least one non-empty field.
 * Otherwise its prompt is identical to creative mode, so it shares the creative node and cache.
 */
export function effectiveMode(stage: StageId, mode: PipelineMode, d: CreativeDirection | undefined): PipelineMode {
  return mode === "directed" && directionEntriesFor(stage, d).length > 0 ? "directed" : "creative";
}

export function directionBlock(stage: StageId, d: CreativeDirection | undefined): string {
  const entries = directionEntriesFor(stage, d);
  if (!entries.length) return "";
  return [
    "CREATIVE DIRECTION FROM THE CLIENT",
    "Follow this direction closely. Where it is specific, it overrides your own ideas. Only invent details it leaves open, and keep them consistent with it.",
    ...entries.map((e) => `${e.label}:\n${e.text}`),
    "Still reply in exactly the output format described above.",
  ].join("\n\n");
}
