import { z } from "zod";
import type { StageId } from "@/config/capabilities";
import { MAX_CAST } from "./cast";
import { MAX_LOCATIONS } from "./locations";

export interface StageDef {
  id: StageId;
  index: string;
  name: string;
  short: string;
  kind: "text" | "image" | "video";
  /** upstream stages whose outputs feed this stage */
  deps: StageId[];
  /** upstream stages used when the pipeline has them, but not required (video uses the images as references) */
  optionalDeps?: StageId[];
  schema?: z.ZodType<any>;
  /** default prompt template. {{placeholders}} are filled by the prompt compiler */
  defaultTemplate: string;
  /** true when one prompt/request is issued per shot */
  perShot: boolean;
  /** true when one prompt/request is issued per cast member (character sheet images) */
  perCharacter?: boolean;
  /** true when one prompt/request is issued per location (location master images) */
  perLocation?: boolean;
}

const nonEmpty = z.string().min(1);

export const scriptSchema = z.object({
  title: nonEmpty,
  logline: nonEmpty,
  /** short brand line for the end card (empty from older prompt versions) */
  tagline: z.string(),
  voiceover: nonEmpty,
  shots: z
    .array(z.object({ id: nonEmpty, beat: nonEmpty, description: nonEmpty, durationSec: z.number() }))
    .min(2)
    .max(6),
});
export const characterSchema = z.object({
  characters: z
    .array(
      z.object({
        id: nonEmpty,
        name: nonEmpty,
        role: nonEmpty,
        appearance: nonEmpty,
        wardrobe: nonEmpty,
        personality: nonEmpty,
        consistencyTokens: z.array(nonEmpty).min(2),
      }),
    )
    .min(1)
    .max(MAX_CAST),
});
export const sceneSchema = z.object({
  location: nonEmpty,
  locations: z
    .array(z.object({ id: nonEmpty, name: nonEmpty, description: nonEmpty, shots: z.array(nonEmpty).min(1) }))
    .min(1)
    .max(MAX_LOCATIONS),
  props: z.array(nonEmpty).min(1),
  timeOfDay: nonEmpty,
  palette: z.array(nonEmpty).min(2),
  mood: nonEmpty,
});
export const actionsSchema = z.object({
  shots: z.array(z.object({ shotId: nonEmpty, characters: z.array(nonEmpty), action: nonEmpty, blocking: nonEmpty })).min(1),
});
export const lightingSchema = z.object({
  shots: z
    .array(z.object({ shotId: nonEmpty, setup: nonEmpty, keyLight: nonEmpty, colorTemp: nonEmpty, mood: nonEmpty }))
    .min(1),
});
export const cameraSchema = z.object({
  shots: z
    .array(z.object({ shotId: nonEmpty, angle: nonEmpty, lens: nonEmpty, movement: nonEmpty, framing: nonEmpty }))
    .min(1),
});

export const SYSTEM_PROMPT =
  "You are a senior advertising creative director working inside an AI ad-production pipeline. " +
  "Follow the instructions exactly. When asked for JSON, reply with a single JSON object and nothing else.";

const BRIEF_BLOCK = `BRIEF
Product: {{product}}
Audience: {{audience}}
Tone: {{tone}}
Total duration: {{durationSec}} seconds
Aspect ratio: {{aspectRatio}}
Brand notes: {{brandNotes}}
Visual style: {{visualStyle}}
Extra instructions: {{extraInstructions}}`;

const CHARACTER_TEMPLATE = `Design the on-screen cast for this ad: every person who appears in the script.

${BRIEF_BLOCK}

SCRIPT
{{script}}

Output JSON with field characters: a list of 1 to ${MAX_CAST} people. Give each one: id ("c1", "c2", ...; c1 is the main character), name, role ("main" or "supporting"), appearance, wardrobe, personality, consistencyTokens (short phrases that must be repeated in every image/video prompt that shows this person, to keep them consistent). Include every person the script describes; leave out crowds and background extras.`;

const SCENE_TEMPLATE = `Design the locations and setting for this ad.

${BRIEF_BLOCK}

SCRIPT
{{script}}

CAST
{{character}}

Output JSON with fields: location (a one-line summary of the overall setting), locations (the distinct places the shots happen in, 1 to ${MAX_LOCATIONS}; each with id "l1","l2",..., name, description (a detailed description of the empty place: layout, furniture, materials, colours, windows, light sources, so it can be drawn the same way from any angle), shots (the ids of the script shots that happen there; every shot belongs to exactly one location)), props (list), timeOfDay, palette (list of colours), mood.`;

const ACTIONS_TEMPLATE = `Plan the cast's actions and blocking for every shot.

${BRIEF_BLOCK}

SCRIPT
{{script}}

CAST
{{character}}

SCENE
{{scene}}

Output JSON with field shots: one item per script shot with shotId, characters (the ids of the cast members visible in the shot, e.g. ["c1"]; an empty list when no person is visible), action, blocking.`;

/**
 * Earlier default templates. A stage whose current template is still one of these is upgraded
 * to the new default (as a new version) when the app starts, because its output format changed.
 */
export const LEGACY_DEFAULTS: Partial<Record<StageId, string[]>> = {
  script: [
    `Write a short video-ad script and storyboard for the brief below.

${BRIEF_BLOCK}

Output JSON with fields: title, logline, voiceover (full narration text), shots (3 to 5 items, each with id "s1","s2",..., beat, description, durationSec). Shot durations should add up to roughly the total duration.`,
    "Write a short video-ad script and storyboard for the brief below.\n\nBRIEF\nProduct: {{product}}\nAudience: {{audience}}\nTone: {{tone}}\nTotal duration: {{durationSec}} seconds\nAspect ratio: {{aspectRatio}}\nBrand notes: {{brandNotes}}\nVisual style: {{visualStyle}}\nExtra instructions: {{extraInstructions}}\n\nOutput JSON with fields: title, logline, voiceover (full narration text), shots (3 to 5 items, each with id \"s1\",\"s2\",..., beat, description, durationSec). Shot durations should add up to roughly the total duration. Each shot is at least 3 seconds. Keep it grounded and believable: everyday moments real people would actually film, real locations, natural behaviour and timing. No slow-motion hero shots and no epic stock-ad clichés.",
  ],
  video: [
    `Video clip for an advertisement, shot {{shotId}} ({{shotDurationSec}} seconds): {{shotDescription}}
Character: {{characterTokens}}. Action: {{actionText}}.
Setting: {{sceneText}}.
Lighting: {{lightingText}}.
Camera: {{cameraText}}.
Style: {{visualStyle}}. Aspect ratio {{aspectRatio}}. Product: {{product}}.`,
    "Real footage from a professionally filmed commercial, shot on location with a cinema camera. Shot {{shotId}} ({{shotDurationSec}} seconds): {{shotDescription}}\nPeople: {{characterTokens}}. Action: {{actionText}}.\nSetting: {{sceneText}}.\nLighting: {{lightingText}}. Keep the light natural and true to life.\nCamera: {{cameraText}}. Natural motion, real-world physics, real-time speed (no slow motion unless the shot asks for it).\nLook: {{visualStyle}} Aspect ratio {{aspectRatio}}. Product: {{product}}.",
  ],
  scene: [
    `Design the location and setting for this ad.

${BRIEF_BLOCK}

SCRIPT
{{script}}

CHARACTER
{{character}}

Output JSON with fields: location, props (list), timeOfDay, palette (list of colours), mood.`,
  ],
  character: [
    `Design the main on-screen character for this ad.

${BRIEF_BLOCK}

SCRIPT
{{script}}

Output JSON with fields: name, appearance, wardrobe, personality, consistencyTokens (short phrases that must be repeated in every image/video prompt to keep the character consistent).`,
  ],
  actions: [
    `Plan the character's actions and blocking for every shot.

${BRIEF_BLOCK}

SCRIPT
{{script}}

CHARACTER
{{character}}

SCENE
{{scene}}

Output JSON with field shots: one item per script shot with shotId, action, blocking.`,
  ],
};

export const STAGES: Record<StageId, StageDef> = {
  script: {
    id: "script",
    index: "1",
    name: "Script + storyboard beats",
    short: "Script",
    kind: "text",
    deps: [],
    schema: scriptSchema,
    perShot: false,
    defaultTemplate: `Write the script and storyboard for a short advertisement for the brief below. It must work as an ad, not just a story: by the last frame the viewer knows the brand, what the product is, and why they would want it.

${BRIEF_BLOCK}

Ad structure:
- Shot 1 is the hook: a specific, striking moment that grabs attention in the first two seconds.
- The product is the hero, not a prop in the background: it drives the action, and at least one shot shows it clearly (packaging and label facing the camera, well lit, in focus).
- Show one clear benefit or feeling the product gives, through what people do, not through explanation.
- The last shot is the payoff: the product at its best in a clean hero product shot that leaves the viewer with the brand.
- The film carries no dialogue: people do not talk to the camera or to each other. Sound effects of the action carry it.
- tagline: a short brand line of 2 to 6 words for the end card, in the brand's voice (no quotes, no hashtags).
- voiceover: the narration you would record for this ad (kept for reference).
Keep it grounded and believable: real people, real locations, natural behaviour and timing. No slow-motion hero shots and no stock-ad clichés.

Output JSON with fields: title, logline, tagline, voiceover (full narration text), shots (3 to 5 items, each with id "s1","s2",..., beat, description, durationSec). Shot durations should add up to roughly the total duration. Each shot is at least 3 seconds.`,
  },
  character: {
    id: "character",
    index: "2",
    name: "Cast / character sheets",
    short: "Cast",
    kind: "text",
    deps: ["script"],
    schema: characterSchema,
    perShot: false,
    defaultTemplate: CHARACTER_TEMPLATE,
  },
  characterImage: {
    id: "characterImage",
    index: "2b",
    name: "Character sheet images",
    short: "Character images",
    kind: "image",
    deps: ["character"],
    perShot: false,
    perCharacter: true,
    defaultTemplate: `Character reference sheet, turnaround view (front, side, back), neutral background.
Character: {{characterName}}. {{characterAppearance}}. Wardrobe: {{characterWardrobe}}. Keep consistent: {{characterTokens}}.
Style: {{visualStyle}}. Aspect ratio {{aspectRatio}}.`,
  },
  productImage: {
    id: "productImage",
    index: "2c",
    name: "Product image",
    short: "Product",
    kind: "image",
    deps: [],
    perShot: false,
    defaultTemplate: `Product reference sheet for an advertisement: {{product}}.
Show only the product, on a plain light-grey studio background, from four angles in one image (front, back, side, and a three-quarter view), plus one close-up of the label or main detail. Accurate shape, materials, colours, packaging and label text, consistent across all views. No people, no props.
Brand notes: {{brandNotes}}
Photorealistic commercial product photography, soft even studio light. Aspect ratio {{aspectRatio}}.`,
  },
  scene: {
    id: "scene",
    index: "3",
    name: "Scene / setting",
    short: "Scene",
    kind: "text",
    deps: ["script", "character"],
    schema: sceneSchema,
    perShot: false,
    defaultTemplate: SCENE_TEMPLATE,
  },
  actions: {
    id: "actions",
    index: "4",
    name: "Actions / blocking",
    short: "Actions",
    kind: "text",
    deps: ["script", "character", "scene"],
    schema: actionsSchema,
    perShot: false,
    defaultTemplate: ACTIONS_TEMPLATE,
  },
  lighting: {
    id: "lighting",
    index: "5",
    name: "Lighting design",
    short: "Lighting",
    kind: "text",
    deps: ["script", "scene", "actions"],
    schema: lightingSchema,
    perShot: false,
    defaultTemplate: `Design the lighting for every shot.

${BRIEF_BLOCK}

SCRIPT
{{script}}

SCENE
{{scene}}

ACTIONS
{{actions}}

Output JSON with field shots: one item per script shot with shotId, setup, keyLight, colorTemp, mood.`,
  },
  camera: {
    id: "camera",
    index: "6",
    name: "Camera plan",
    short: "Camera",
    kind: "text",
    deps: ["script", "actions", "lighting"],
    schema: cameraSchema,
    perShot: false,
    defaultTemplate: `Plan the camera for every shot.

${BRIEF_BLOCK}

SCRIPT
{{script}}

ACTIONS
{{actions}}

LIGHTING
{{lighting}}

Output JSON with field shots: one item per script shot with shotId, angle, lens, movement, framing.`,
  },
  locationImage: {
    id: "locationImage",
    index: "6b",
    name: "Location masters",
    short: "Locations",
    kind: "image",
    deps: ["scene"],
    perShot: false,
    perLocation: true,
    defaultTemplate: `Empty location for a commercial, wide establishing view that shows the whole place, no people: {{locationName}}.
{{locationDescription}}
Time of day: {{timeOfDay}}. Colour palette: {{palette}}. Props in place: {{props}}.
Look: {{visualStyle}} Aspect ratio {{aspectRatio}}.`,
  },
  shotSetting: {
    id: "shotSetting",
    index: "6c",
    name: "Shot settings (camera angles)",
    short: "Shot settings",
    kind: "image",
    deps: ["script", "scene", "lighting", "camera", "locationImage"],
    perShot: true,
    defaultTemplate: `The empty set for shot {{shotId}} of a commercial, no people: the same place as the location reference image ({{locationName}}), seen from this shot's camera angle.
Camera: {{cameraText}}.
Lighting: {{lightingText}}.
Keep every wall, window, piece of furniture, material and colour exactly as in the location reference; only the viewpoint changes. Props in place: {{props}}.
Look: {{visualStyle}} Aspect ratio {{aspectRatio}}.`,
  },
  keyframes: {
    id: "keyframes",
    index: "7",
    name: "Keyframe images",
    short: "Keyframes",
    kind: "image",
    deps: ["script", "character", "scene", "actions", "lighting", "camera"],
    // built from references: the shot's empty set, the people in the shot, and the product
    optionalDeps: ["characterImage", "productImage", "shotSetting"],
    perShot: true,
    defaultTemplate: `Cinematic keyframe for an advertisement, shot {{shotId}}: {{shotDescription}}
Character: {{characterTokens}}. Action: {{actionText}}.
Setting: {{sceneText}}.
Lighting: {{lightingText}}.
Camera: {{cameraText}}.
Style: {{visualStyle}}. Aspect ratio {{aspectRatio}}. Product: {{product}}.`,
  },
  video: {
    id: "video",
    index: "8",
    name: "Final video",
    short: "Video",
    kind: "video",
    deps: ["script", "character", "scene", "actions", "lighting", "camera"],
    // each shot starts on its keyframe and keeps the hero from the character sheet
    optionalDeps: ["characterImage", "productImage", "keyframes"],
    perShot: true,
    defaultTemplate: `Real footage from a professionally filmed commercial, shot on location with a cinema camera. Shot {{shotId}} ({{shotDurationSec}} seconds): {{shotDescription}}
People: {{characterTokens}}. Action: {{actionText}}.
Setting: {{sceneText}}.
Lighting: {{lightingText}}. Keep the light natural and true to life.
Camera: {{cameraText}}. Natural motion, real-world physics, real-time speed (no slow motion unless the shot asks for it).
Sound: sound effects only, crisp and mixed up front to punch up the key action in this shot (for example the grind, the pour, the click, the first sip), over quiet natural room tone. No speech, no dialogue, no voiceover, no singing and no music with vocals; people do not talk or move their lips as if speaking.
Look: {{visualStyle}} Aspect ratio {{aspectRatio}}. Product: {{product}}.`,
  },
};

export const GLOBAL_STAGE = "_global" as const;

export const DEFAULT_STYLE = {
  tone: "energetic and aspirational",
  visualStyle: "cinematic, shallow depth of field, rich colour grade",
  aspectRatio: "16:9",
  durationSec: 12,
  extraInstructions: "No on-screen text or logos unless the brand notes ask for them.",
};

export const STAGE_LIST = Object.values(STAGES);

export const SEED_BRIEFS = [
  {
    name: "Sneaker launch",
    product: "AeroStride 9 running sneaker",
    audience: "Urban runners aged 20-35",
    tone: "bold, kinetic, motivating",
    durationSec: 12,
    aspectRatio: "16:9",
    brandNotes: "Neon lime accent colour. Show the shoe in the first 3 seconds.",
  },
  {
    name: "Skincare serum",
    product: "Lumina Dew vitamin C face serum",
    audience: "Women aged 25-45 who care about clean beauty",
    tone: "calm, luxurious, trustworthy",
    durationSec: 12,
    aspectRatio: "9:16",
    brandNotes: "Soft golden light, glass dropper bottle hero shot, no before/after claims.",
  },
  {
    name: "Coffee brand",
    product: "Ember & Oak small-batch roasted coffee",
    audience: "Remote workers and coffee enthusiasts aged 25-50",
    tone: "warm, cozy, craft-focused",
    durationSec: 12,
    aspectRatio: "16:9",
    brandNotes: "Morning ritual feel, steam and texture close-ups, earthy palette.",
  },
];
