import type { Vendor } from "@/config/models";
import type { Brief } from "@/lib/pipeline/types";
import type { DirectorScript, ScriptCharacter, ScriptShot } from "./schemas";
import type { DirectorStyle } from "./types";
import { MAX_SHOTS, adBudget, takeWindows } from "./script";

/**
 * Prompt text of the Director pipeline. Every vendor gets the same text for the same inputs; the only
 * vendor-aware text is the shot breakdown (step 4), whose job is to write for the chosen video model.
 */

export const DIRECTOR_SYSTEM =
  "You are an award-winning commercial director and editor working inside an AI ad-production pipeline. " +
  "You plan ads shot by shot like a real film shoot, and you check the work of image and video models against your plan. " +
  "Follow the instructions exactly. When asked for JSON, reply with a single JSON object and nothing else.";

export function styleLine(style: DirectorStyle): string {
  return style === "creative"
    ? "Visual style: a creative, stylised commercial. Stylisation is allowed, but people, product and places must stay consistent from shot to shot."
    : "Visual style: photorealistic live-action TV commercial, shot on a cinema camera. Real people, real materials, real light. Never CGI, illustration, 3D render or cartoon.";
}

function briefBlock(b: Brief): string {
  const d = b.direction;
  const dir = d
    ? Object.entries({ Story: d.story, Hero: d.hero, Setting: d.setting, Storyboard: d.storyboard, Lighting: d.lighting, Camera: d.camera })
        .filter(([, v]) => v?.trim())
        .map(([k, v]) => `- ${k}: ${v.trim()}`)
        .join("\n")
    : "";
  return [
    "BRIEF",
    `Product: ${b.product}`,
    `Audience: ${b.audience}`,
    `Tone: ${b.tone || "(not given)"}`,
    `Target length: about ${b.durationSec} seconds`,
    `Aspect ratio: ${b.aspectRatio}`,
    `Brand notes: ${b.brandNotes || "(none)"}`,
    dir ? `\nTHE CLIENT'S OWN DIRECTION (follow it wherever it is given):\n${dir}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export interface UploadSummary {
  product: number;
  characters: number;
  locations: number;
}

// ------------------------------------------------------------------ step 1

// What the director returns. Claude's schema is small (see directorWireSchema), so lists of objects are lists of
// "a | b | c" strings, and the allowed values of the enums are named here instead of in the schema.
const PLAN_FIELDS = `title, logline, tagline (short end line), grade ("warm" | "cool" | "punchy" | "soft" | "neutral"), story {hook, build, payoff, close}, storyboardBeats ["b1 | text", "b2 | text", ...], product {name, description, packaging, keyFeatures}, characters [{id, name, role, appearance, wardrobe, keyFeatures}], locations [{id, name, description, timeOfDay, layout, lighting}], props [{id, name, description, hero}]`;
const SHOT_FIELDS = `shots [{id, beat ("hook" | "build" | "payoff" | "close"), durationSec, screenSec, editIn, actionSec, locationId, characterIds, propIds, productVisible, action, performance, blocking, camera {angle, lens (a number of degrees: 8, 12, 18, 29, 47, 63, 84 or 107), framing, movement}, lighting, sound, startState, endState, cutToNext ("cut_on_action" | "match_cut" | "insert" | "whip_pan" | "dissolve" | "hard_cut" | "none"), cutNote, storyboardBeatIds ["b1", ...], inFrame, productLook, cutBridge, actingTask ["characterId | direction | motive | goal | obstacle | tactic", ...], foley ["atSec | sound", ...]}]`;

/**
 * "all": one answer with everything (tests, and the shape of the whole task).
 * "plan" and "shots": the two requests the pipeline really sends, because the schema for everything at once is too big
 * for Claude. The shots request carries the finished plan.
 */
export type ScriptPart = "all" | "plan" | "shots";
function returnLine(part: ScriptPart, plan?: unknown): string {
  if (part === "plan")
    return `THIS IS STEP 1 OF 2: write the plan only. Do not write the shots yet: they are written in step 2, from your plan, so plan the cast, the places, the floor plans and the storyboard beats that the shots will need.\nReturn JSON with: ${PLAN_FIELDS}.`;
  if (part === "shots")
    return `THIS IS STEP 2 OF 2: the plan below is already written. Write the shots now, using exactly its ids, names, floor plans and storyboard beats. Every storyboard beat of the plan is covered by at least one shot.\n\nTHE PLAN (JSON)\n${JSON.stringify(plan ?? {})}\n\nReturn JSON with: ${SHOT_FIELDS}.`;
  return `Return JSON with: ${PLAN_FIELDS}, ${SHOT_FIELDS}.`;
}

export function scriptPrompt(b: Brief, style: DirectorStyle, range: { min: number; max: number }, uploads: UploadSummary, part: ScriptPart = "all", plan?: unknown): string {
  const up: string[] = [];
  if (uploads.product) up.push("- The images labelled \"client product photo\" show the REAL product. Describe the product exactly as it looks there.");
  if (uploads.characters)
    up.push(`- The images labelled "client character photo N" show the real people to cast, in order: photo 1 is character c1, photo 2 is c2. Write the cast to match them exactly (you must have at least ${uploads.characters} character(s)).`);
  if (uploads.locations)
    up.push(`- The images labelled "client location photo N" show the real locations, in order: photo 1 is l1, photo 2 is l2. Describe them exactly as they look (you must have at least ${uploads.locations} location(s)).`);

  return `Write the director's shooting script for this ad. It must play as ONE connected story, not a set of separate clips.

${briefBlock(b)}

${styleLine(style)}
${up.length ? `\nCLIENT PHOTOS (hard references, they override your own ideas):\n${up.join("\n")}\n` : ""}
REALISM (non-negotiable unless the brief is explicitly surreal)
- Everything happens the way it would in real life, in that real place: real behaviour, real objects, real physics, real layouts. Ask of every beat: "would a real person do exactly this here?" If not, change it.
- Food and drink are always appetizing and hygienic, styled like a food photographer would: in their packaging, on a plate, napkin, board or tray, or in a hand, and always on clean surfaces.
- Sizes are true to life (a croissant fits in one hand; a phone fits in a pocket). Hero shots get bigger by framing closer; the object keeps its true size.
- The product is used exactly the way it is really used. Object states carry over: an opened pack stays open, a bitten croissant stays bitten, a drink that was poured stays poured.
- People behave believably for their age, culture and the setting: grounded acting, eyes on each other and on the objects, plausible coincidences. Comedy comes from real, recognisable moments.
- CASTING: people look like real, ordinary people from the audience: natural skin texture with pores, small imperfections and real hair; everyday, slightly asymmetrical faces and builds, as real people look when photographed without retouching.
- Places have the real details of that kind of place (a convenience store has its shelves, fridges, counter and price tags; a street has kerbs, passers-by, signs) and only what would really be there.

STORY
- Give it a clear arc: hook (stops the scroll in the first seconds) -> build (the moment or problem) -> payoff (the product solves it or makes the moment) -> close (the product hero shot).
- The same characters carry the story through every shot. Keep the cast small: 0 to 3 people.

STORYBOARD FIDELITY
- When the client gives a storyboard, first split it into numbered beats in "storyboardBeats", one string per beat written "id | text" (e.g. "b1 | A boy and a girl run into the store"; ids b1, b2, ...; one beat is one event the client wrote, in the client's order, in the client's own words; no "|" inside the text). Every beat appears on screen, in order, and each shot lists the beat ids it covers in "storyboardBeatIds" (a list such as ["b1", "b2"]). When the client gives no storyboard, "storyboardBeats" and every "storyboardBeatIds" are [].
- Every storyboard beat stays in the ad. When the story does not fit the length, shorten the beats you added yourself and simplify actions, and say what you shortened in "logline". Merge only beats the client did not write.
- A discovery beat (someone notices something) is shown by the look, then the object, in ONE camera move that follows the eyeline. The discovered object is visible in the shot before the discovery.

PACING (you are the editor too)
- Match the tempo to the tone and the product. Energetic, sporty briefs: quick cuts (often 1-2 s on screen), fast real-time action, dynamic camera (tracking, handheld, whip). Calm, premium or emotional briefs: longer holds (3-6 s) and slower moves. Mix lengths for rhythm: a run of quick cuts, then a held hero shot.
- QUALITY OVER QUANTITY: one or two strong shots that play out fully beat three or four rushed ones. Viewers need time to take in each moment. If the story does not fit the length, shorten the beats the client did not write and simplify actions; every beat plays at its natural speed.
- REAL-TIME ACTIONS: for every shot set actionSec = how long its action really takes at natural speed in real life (people walking in and spotting something ~2 s; two people grabbing for the same item, a short tug-of-war and one winning ~4-5 s; tearing a croissant and the filling stretching ~2-3 s; a bite, chew and reaction ~3 s). screenSec is at least actionSec.
- Give the story's core moment (the conflict, the payoff) the most screen time.
- Every shot must PLAY: it ends only after its action has landed and the viewer has read it. Every shot ends after its own action has landed, except a cut on action that the next shot completes. Quick flash cuts (under 1 s) are only for pure energy inserts with no story in them.
- Plan a little slack: video models are slower than your timestamps, and the editor will trim each clip after watching it.
- SCENES: beats in the same place and continuous moment are ONE shot with one continuous camera path (start framing, a move with its speed, end framing), and the video model films that shot as one take (so motion, light and sound flow). Split into shots only at a change of place or a jump in time, and use a dissolve or a hard cut there. Keep one place continuous rather than hopping between places.
- Everything plays at real-time speed. Use slow motion only when you mean it, for one beat, and write "slow motion" in that shot's action.
- Use 2 to ${MAX_SHOTS} shots. Every shot costs a full generated clip however short it is on screen, so do not add shots that do not earn their place.

SHOTS
- screenSec: how long the shot stays on screen in the edit (any length from 0.5 s; your call).
- HARD LENGTH LIMIT: the screenSec of all shots add up to between ${adBudget(b).min} and ${adBudget(b).max} seconds, and the sum stays at or under ${adBudget(b).max} s${b.endCard?.enabled ? ` (the brief is ${b.durationSec} s and a ${b.durationSec - adBudget(b).max} s logo end card is added after your shots)` : ""}; up to 2 s shorter is fine. Check the sum before you answer.
- durationSec: the clip the video model generates, a whole number of seconds from ${range.min} to ${range.max}, at least editIn + screenSec. Use the SHORTEST clip that fits: you pay for every generated second, so do not pad (editIn of about 0.5-1 s is enough lead-in).
- editIn: the second in the generated clip where the part kept on screen starts. Time the action so the moment you want falls inside editIn .. editIn + screenSec (e.g. a 1 s shot of a foot strike: durationSec ${range.min}, the strike at 1.5 s, editIn 1.0, screenSec 1.0).
- BE SUPER SPECIFIC, like a shot list for a real crew: nothing generic, nothing the crew would have to guess.
- "action" is what happens during the generated clip, in time order with timestamps: who moves where (frame left/right, foreground/background), what each hand holds and does, where each person looks.
- "performance" is the gaze and the gestures of every person in the shot, written as what the camera can SEE: where the eyes go and for how long, what the hands do, posture, breathing and the timing of each. Good: "Tan's eyes stay on the empty hook for a beat, slide to Mint, his hand drops to his side, he exhales through his nose and gives a small half-laugh". The feeling comes from the person's acting task (see ACTING). Keep it natural and readable. "" only when no person is in shot.
- Shoot emotional beats close enough to read the face (medium close-up or closer), and give them time to land.
- Name concrete, real things: materials, colours, textures, the exact state of the product (sealed pack, lid open, croissant torn in half, one bite taken) in every shot.
- lighting: source, direction, quality and colour temperature (e.g. "cool overhead fluorescent tubes, soft, 5000K, with warm daylight from the glass doors behind frame left").
- camera: angle, lens as a field of view in degrees (one of 8, 12, 18, 29, 47, 63, 84, 107), framing, and one continuous camera path with no cuts: the start framing, the move with its speed in km/h, the end framing (e.g. "static", "handheld push-in at 3 km/h from medium shot to close-up", "tracking right at 6 km/h"). Every move follows an action or a gaze.
- startState is what the frame looks like on the clip's first frame; endState is the last frame. Positions, hands, what each person holds, where they look.
- Continuity: the next shot's startState continues this shot's endState (same wardrobe, same props in the same hands, same side of frame, same light), unless the cut is a dissolve to a new time or place.
- sound: ambient sound and sound effects only; the ad plays without dialogue, voice-over or music.
- On-screen text is limited to the product's own label.

SET, BLOCKING AND CONTINUITY (plan the shoot like a real production, before any shot)
- For every location write a floor plan (layout) that never changes: where the entrance is, where every set piece the story uses stands (which wall, how far in, its exact form and size: e.g. "a tall white five-tier bakery rack against the right wall, 3 m inside the door; the last Bow pack sits alone on the third tier at chest height"), the counter, fridges, windows, and the clear floor space where the action happens. Name each set piece once and keep calling it the same thing.
- For every location write its lighting once (sources, direction, colour); every shot in that place keeps it.
- blocking (every shot): where each person and the product are IN THE FLOOR PLAN (e.g. "Ploy and Nat stand side by side in front of the bakery rack, facing it, Ploy on the door side"), and where the camera stands and faces (e.g. "camera behind the rack's third tier, looking out at their faces through the gap"). Consecutive shots in one place must agree: people do not jump to another spot between cuts unless the action moves them there.
- A set piece stays what it is: a shelf stays that shelf in every shot.
- Continuity notes: in startState and endState write the exact state and position of the product and every prop (sealed or open, in whose hand, on which tier) so the next shot picks it up exactly.
- inFrame (every shot): the set pieces visible in that shot, named exactly as in the location's layout, with the product's exact tier or position (e.g. "the tall white bakery rack's third tier at chest height, the last pack alone on it"). A close-up shows the same set piece from nearer.
- productLook (every shot where the product is visible; "" otherwise): the product's keyFeatures and packaging copied in full, in positive words, as seen in that shot (state of the pack, what is in whose hand).
- cutBridge (every shot except the last, "" for the last): the set piece, product state and hand and body positions that are identical on both sides of the cut into the next shot.

ACTING
- actingTask (one string for every person in frame; [] when nobody is), written "characterId | direction | motive | goal | obstacle | tactic": six parts separated by " | ", with no "|" inside a part (e.g. "c1 | keep it painless | for her mother | send him off strong | the real feeling pressing up | packs the socks and steals a look at him, snapping back when he looks up"). direction is the one unspoken direction the whole scene plays towards (shared by everyone in it, and separate from the ad's purpose); motive is why this person pushes that direction; goal is their personal fight in the scene; obstacle is what presses against the direction; tactic is what they DO to the other person or the object, with the eye-work as the action ("checks both of her eyes for a spark of trust", "steals a look at the pack and snaps back before he turns"). Silent people and listeners get a task too.
- Characters play the task, and the audience reads the feeling from the task. "performance" holds gaze and gestures only.

FOLEY
- foley (every shot with eating or handling of the product or a prop; [] otherwise): a list of strings written "atSec | sound", where atSec is seconds from the start of that shot's action and sound is one specific sound, e.g. "2.1 | crisp snap of the chocolate shell, then flaky crackle". Every bite, tear, pour, unwrap, grab and set-down of the product gets an entry.

WRITING
- Write every field as what is visible: what is in frame, what the camera does, what the hands and eyes do.

FILM GRAMMAR (this is what makes cuts feel smooth)
- Screen direction: someone moving left-to-right keeps moving left-to-right across cuts, unless we see them turn.
- 180-degree rule: in shots with two or more people, each keeps their side of frame from shot to shot (e.g. Mint always frame left, Tan always frame right). Write the sides in startState and endState.
- Eyelines: if someone looks off frame right, the next shot shows what they look at from the matching side.
- Motivated camera: every camera move follows an action or reveals something; no move for its own sake.

COLOUR GRADE (grade): one grade for the whole ad, chosen from the product and tone: "warm" (food, home, cosy, nostalgic), "cool" (tech, clean, night, fresh), "punchy" (sport, energy, youth), "soft" (beauty, baby, gentle, premium calm), "neutral" (anything else).

CUTS (cutToNext, the cut from this shot into the next, at a change of place or time; the last shot uses "none")
- cut_on_action: an action starts at the end of this shot and finishes at the start of the next (hides the join best).
- match_cut: a similar shape or movement carries across the cut.
- insert: the next shot is a close detail (often the product) inside the same moment.
- whip_pan: the camera whips away at the end of this shot into the next.
- dissolve: only for a jump in time or place.
- hard_cut: a plain cut.
Use cutNote to say what carries across the cut.

IDS
- characters c1, c2...; locations l1, l2...; props p1, p2...; shots s1, s2... Shots refer to them by id.
- keyFeatures (product and characters): short phrases that must look the same in every image, e.g. "green glass bottle with gold cap", "short black bob haircut", "red rain jacket".
- props: hero is true only for a prop the story depends on (at most 2).

PRODUCT AND PACKAGING
- The product's packaging (box, tray, bag, bottle, wrapper...) is PART OF THE PRODUCT, not a prop. Describe it exactly in product.packaging: container type, material, colour, shape, label and brand name as they really are${uploads.product ? " in the client product photo" : ""}. Use "" only if the product has no packaging.
- Use the real brand name exactly as given. A prop or story name stays a name ("the last croissant" is not a brand).
- Every packaged unit in the ad (on the shelf, in a hand, in a crate, opened on a lap) is that same packaging. A prop may hold several units (a crate of the product), but the units in it are the product as described.

${returnLine(part, plan)}`;
}

// ------------------------------------------------------------------ step 2: reference images

export function characterRefPrompt(c: ScriptCharacter, style: DirectorStyle): string {
  return `Character reference sheet for an ad shoot: ${c.name}, ${c.role}.
Appearance: ${c.appearance}
Wardrobe: ${c.wardrobe}
Key features that must be visible: ${c.keyFeatures.join("; ")}
Layout: the same single person shown twice side by side: a full-body front view standing in a neutral pose, and a head-and-shoulders close-up. Plain light-grey studio background, soft even light, no text, no other people.
A real, ordinary person, photographed not retouched: natural skin texture with pores and small imperfections, real hair with flyaways, an everyday face, not a model or an "AI face".
${styleLine(style)}`;
}

export function productRefPrompt(s: DirectorScript, style: DirectorStyle): string {
  return `Product reference photo (packshot) for an ad shoot: ${s.product.name}.
${s.product.description}${s.product.packaging ? `\nPackaging (exact): ${s.product.packaging}` : ""}
Key features that must be exact: ${s.product.keyFeatures.join("; ")}
The product alone, centred, front three-quarter view, on a plain neutral background, soft studio light. The label is sharp and readable. No other objects, no added text.
${styleLine(style)}`;
}

export function locationRefPrompt(l: DirectorScript["locations"][number], style: DirectorStyle): string {
  return `Location reference plate for an ad shoot: ${l.name}.
${l.description}
Time of day: ${l.timeOfDay}.${l.layout ? `\nFloor plan (exact, this is the set every shot is filmed in): ${l.layout}` : ""}${l.lighting ? `\nLighting: ${l.lighting}` : ""}
A wide establishing view of the empty location at eye level that clearly shows the set pieces of the floor plan where the action happens, each in its planned place and form. No people, no text.
${styleLine(style)}`;
}

export function propRefPrompt(p: DirectorScript["props"][number], s: DirectorScript, style: DirectorStyle): string {
  return `Prop reference photo for an ad shoot: ${p.name}.
${p.description}
The prop alone, centred, on a plain neutral background, soft studio light. No added text.
The product reference image shows the advertised product, ${s.product.name}${s.product.packaging ? `, packaged as: ${s.product.packaging}` : ""}. If this prop holds or shows the product, every unit must be an exact copy of the product reference (same packaging, label, colours and brand name). Never invent a different package or brand.
${styleLine(style)}`;
}

/** Text character sheet from the reference image, for video models that refuse face images. */
export function characterSheetPrompt(c: ScriptCharacter): string {
  return `Image 1 is the reference of ${c.name} (${c.role}) for an ad. A video model will have to draw this exact person from text alone, without seeing the image.
Write a character sheet that keeps EVERY identifying feature visible in Image 1: apparent age range, face shape, skin tone, eyes (colour, shape), eyebrows, nose, lips, hair (colour, length, texture, style, parting), facial hair, marks or freckles, build and height impression, wardrobe (each garment with colour and material), shoes, accessories.
The script describes them as: ${c.appearance}. Wardrobe: ${c.wardrobe}. Where Image 1 differs from the script, describe Image 1.
Return JSON: sheet (one paragraph of 80-140 words in plain sentences, no names of real people) and keyFeatures (5-10 short phrases that must never change between shots).`;
}

// ------------------------------------------------------------------ steps 3 and 6: checks

/** How the approved reference images sent after the checked image(s) are introduced. */
const refsLine = (refs: string[], first: number) =>
  refs.length
    ? `\nImages ${first}-${first + refs.length - 1} are the APPROVED references (${refs.join("; ")}). Anything they show (people, product, packaging, labels, brand names, places) must look the same in the checked image.`
    : "";

export function checkPrompt(what: string, spec: string, items: string[], refs: string[] = []): string {
  return `Image 1 is ${what}. Check it against the director's plan below.${refsLine(refs, 2)}

PLAN
${spec}

CHECKLIST
${items.map((t, i) => `${i + 1}. ${t}`).join("\n")}

For every checklist item, in the same order, answer ok (true or false) with a short note on what you see. Judge facts only: colours, counts, who and what is present, framing, light, style. Do not judge taste or beauty. Small differences that a viewer would not notice are ok.
Then write fix: if any item is false, concrete instructions for the image model to fix it on the next try (what to change, not what is right); otherwise an empty string.
Return JSON: items [{item, ok, note}] (one per checklist item, item = the checklist text) and fix.`;
}

export function pickPrompt(what: string, spec: string, items: string[], refs: string[] = []): string {
  return `Image 1 (A) and Image 2 (B) are two attempts at ${what}. Neither passed every check.${refsLine(refs, 3)}

PLAN
${spec}

CHECKLIST
${items.map((t, i) => `${i + 1}. ${t}`).join("\n")}

Choose the attempt that matches the plan better: first the number of checklist items it gets right, then how serious its mistakes are (wrong person or product is worse than a small lighting difference), then overall quality.
Return JSON: better ("A" or "B") and reason (one sentence).`;
}

// ------------------------------------------------------------------ step 4: shot breakdown

const VIDEO_TIPS: Partial<Record<Vendor, string>> = {
  bytedance:
    "Seedance refuses any input image that shows a realistic person and receives only the keyframe, so the text carries the people, the product and the set: code adds those blocks (identity, floor plan, light) around your text, so write the motion in time order along one continuous camera path, no cuts inside a take.",
  gemini:
    "Gemini Omni starts the clip from the keyframe and also sees the reference images. Keep the text on motion in time order along one continuous camera path, no cuts inside a take, plus ambient sound; the keyframe already shows what the shot looks like.",
};

export function breakdownPrompt(s: DirectorScript, sheets: Record<string, string>, videoVendor: Vendor, videoModel: string, style: DirectorStyle): string {
  const cast = s.characters.map((c) => `- ${c.id} ${c.name}: ${sheets[c.id] ?? `${c.appearance}; wardrobe: ${c.wardrobe}`}`).join("\n") || "- (no people)";
  return `Break the director's script below into per-shot prompts for the image and video models. The ad must feel like one continuous film.

VIDEO MODEL: ${videoModel}. ${VIDEO_TIPS[videoVendor] ?? "Keep the videoPrompt short and focused on motion in time order along one continuous camera path, no cuts inside a take."}
${styleLine(style)}

CHARACTER SHEETS
${cast}

SCRIPT (JSON)
${JSON.stringify({ story: s.story, product: s.product, characters: s.characters.map((c) => ({ id: c.id, name: c.name })), locations: s.locations, props: s.props, shots: s.shots }, null, 1)}

For every shot, in order, write:
- keyframePrompt: the shot's FIRST frame as one still image (its startState): who is where and what they hold, the location, the framing, angle and lens, the light. 60-120 words. Reference images of the location, the people, the product and hero props are attached to the image model, so say "the woman from the reference", "the product from the reference" rather than inventing new looks.
- videoPrompt: what happens during the generated clip (durationSec), starting from the keyframe: the action in time order with its pace (fast, explosive, snappy... or calm), the shot's gaze and gestures (the exact, natural acting), ending on the endState, one continuous camera path with no cuts, and the ambient sound. Only the part from editIn for screenSec seconds is shown, so make sure the key moment happens there. Real-time speed unless the script says slow motion. 40-90 words. No dialogue, no voice-over, no music, no on-screen text.
- continuityIn: what must match the previous shot's last frame ("" for the first shot).
- continuityOut: what the next shot must pick up ("" for the last shot).
Return JSON: shots [{shotId, keyframePrompt, videoPrompt, continuityIn, continuityOut}], one per script shot, same ids and order.`;
}

/** The text sent to the image model for a keyframe. */
export function keyframePrompt(base: string, shot: ScriptShot, continuityIn: string, style: DirectorStyle, loc?: { layout?: string; lighting?: string }): string {
  return `${base}${loc?.layout ? `\nThe set (fixed floor plan, as in the location reference): ${loc.layout}` : ""}${shot.blocking ? `\nBlocking and camera position in that set: ${shot.blocking}` : ""}${loc?.lighting ? `\nLocation lighting: ${loc.lighting}` : ""}${shot.performance ? `\nActing (natural, not exaggerated): ${shot.performance}` : ""}
Camera: ${shot.camera.framing}, ${shot.camera.angle}, ${shot.camera.lens}.
Light: ${shot.lighting}.${continuityIn ? `\nContinuity from the previous shot: ${continuityIn}` : ""}
${styleLine(style)} No text, captions or logos except the product's own label.`;
}

/** The text sent to the video model for a clip. */
export function videoPrompt(base: string, shot: ScriptShot, continuityOut: string): string {
  return `${base}${continuityOut ? `\nEnd the shot so that: ${continuityOut}` : ""}
Sound: ${shot.sound}. ${/slow[ -]?mo/i.test(shot.action) ? "" : "Real-time speed, no slow motion. "}No dialogue, no voice-over, no music, no on-screen text.`;
}

export const fixLine = (fix: string) => `\n\nCORRECTIONS FROM THE DIRECTOR'S REVIEW OF THE LAST ATTEMPT (apply all of them):\n${fix}`;
export const noteLine = (note: string) => `\n\nHUMAN REVIEWER'S NOTE ON THE LAST VERSION OF THIS SHOT (fix this):\n${note}`;

// ------------------------------------------------------------------ step 8: edit (the editor watches the footage)

export function editPrompt(sh: ScriptShot, prev: ScriptShot | null, next: ScriptShot | null, times: number[], clipSec: number, maxSec: number): string {
  return `You are the editor. Images 1-${times.length} are frames of the generated clip for shot ${sh.id}, at these times (seconds): ${times.map((t) => t.toFixed(2)).join(", ")}. The clip is ${clipSec.toFixed(2)} s long.

SHOT PLAN
- Beat: ${sh.beat}. Planned action: ${sh.action}
- Planned on screen: about ${sh.screenSec} s (planned start ${sh.editIn} s), but the model's timing rarely matches the plan: decide from the frames.
- The key action takes about ${sh.actionSec ?? sh.screenSec} s at natural speed: keep ALL of it, never a sped-up or chopped version.
- Cut in from the previous shot: ${prev ? `${prev.cutToNext.replace(/_/g, " ")} (${prev.cutNote || "no note"}); previous shot ends on: ${prev.endState}` : "this is the first shot"}
- Cut out to the next shot: ${next ? `${sh.cutToNext.replace(/_/g, " ")} (${sh.cutNote || "no note"}); next shot starts on: ${next.startState}` : "this is the last shot (hold it so the ad can end)"}

Choose the part (or parts) of the clip to keep:
- Usually one continuous piece. You may keep up to 3 pieces in order when the take has its own internal cuts (the picture changes set-up) and a beat in between must go to respect the length: cut at those internal cuts or to skip a glitch, and keep every piece a whole action.
- Start just before the key motion begins (or on the motion, for a cut on action coming in). Skip dead frames where nothing happens.
- End only after the key action has fully landed and read (e.g. the hand has the pack, the bite is taken, the reaction shows), plus a short beat. Never cut it off halfway, unless the next shot is a cut on action that continues it.
- Skip frames with visible glitches (objects appearing or duplicating, melting hands or faces, sudden jumps).
- HARD LIMIT: all pieces together at most ${maxSec.toFixed(1)} s (the ad has a fixed length). Shorter is fine once the action has landed. Stay inside the clip.
Return JSON: segments [{editIn (seconds from the clip start), screenSec (seconds kept)}] in time order, and reason (one sentence on what is kept and why it ends there).`;
}

// ------------------------------------------------------------------ scene mode: one continuous take

/**
 * The LLM's only job for a take: the timed beats. Code adds the fixed blocks (set, people, product, light, sound,
 * acting tasks, foley) around them, word for word from the script (assemble.ts), so none of that is repeated here.
 */
export function scenePrompt(sc: { id: string; durationSec: number }, shots: ScriptShot[], s: DirectorScript, videoVendor: Vendor, videoModel: string, style: DirectorStyle): string {
  const loc = s.locations.find((l) => l.id === shots[0].locationId);
  const win = takeWindows(shots);
  const beatIds = new Set(shots.flatMap((x) => x.storyboardBeatIds ?? []));
  const beats = (s.storyboardBeats ?? []).filter((b) => beatIds.has(b.id));
  const people = [...new Set(shots.flatMap((x) => x.characterIds))].map((id) => s.characters.find((c) => c.id === id)).filter(Boolean).map((c) => `${c!.name} (${c!.role})`);
  return `Write ONLY the timed beats of ONE continuous take of ${sc.durationSec} seconds for the video model ${videoModel}. The fixed blocks (set, people, product, light, sound) are added around your beats by code, so do not repeat them, but DO name every set piece by the exact name used in the FLOOR PLAN.

VIDEO MODEL: ${videoModel}. ${VIDEO_TIPS[videoVendor] ?? ""}
${styleLine(style)}

FLOOR PLAN (fixed, every framing of this take is filmed in this same set): ${loc?.layout || loc?.name || shots[0].locationId}
PEOPLE: ${people.join(", ") || "(no people)"}

THE SHOTS OF THIS SCENE, IN ORDER (each has its window on the take's clock)
${shots
  .map(
    (x, i) =>
      `${i + 1}. ${x.id}, take time ${win[i].start}-${win[i].end} s (${x.actionSec ?? x.screenSec ?? x.durationSec} s at natural speed)${x.storyboardBeatIds?.length ? `, covers storyboard beat ${x.storyboardBeatIds.join(", ")}` : ""}: ${x.action} Camera: ${x.camera.framing}, ${x.camera.angle}, ${x.camera.lens}, ${x.camera.movement}.${x.inFrame ? ` In frame: ${x.inFrame}.` : ""}${x.productLook ? ` Product: ${x.productLook}` : ""}${x.blocking ? ` Blocking: ${x.blocking}.` : ""}${x.performance ? ` Gaze and gestures: ${x.performance}` : ""} Ends on: ${x.endState}${x.cutBridge ? ` Identical into the next framing: ${x.cutBridge}` : ""}`,
  )
  .join("\n")}

STORYBOARD BEATS TO COVER, IN ORDER: ${beats.length ? beats.map((b) => `${b.id}: ${b.text}`).join(" | ") : "(none given)"}

Rules
1. One continuous take. Each change of framing is a camera move that flows from the previous framing: pan, tilt, push-in or rack focus, with the speed stated (e.g. "pushes in over 3 s").
2. The set stays the same. In every beat, name the set piece in frame (inFrame) and where the product sits on it.
3. When a person notices something, write their eyeline first, then let the camera follow their gaze to the object in the same move, ending with the person still in frame.
4. Performance is written as what the person is doing to the other person or the object, with the eye-work as the action. Gaze and gestures only; the feeling comes from the task.
5. Every beat ends with one line: what the frame holds (who is where, what is in whose hands).
6. Cover every storyboard beat above, in order, each as its own beat. Start each line with its number and shot, e.g. "Beat 1 (s1), 0-2 s: ...", use the take times given for each shot, and let the last beat hold until the take ends.
7. Everything positive: describe what is seen. Speeds in km/h, FOV in degrees.
Return JSON: beats.`;
}

export function videoCheckPrompt(what: string, items: string[], times: number[], refs: string[]): string {
  return `Images 1-${times.length} are frames of ${what}, sampled at these times (seconds): ${times.map((t) => t.toFixed(1)).join(", ")}.${refsLine(refs, times.length + 1)}

CHECKLIST (judge across ALL frames: one bad frame fails an item)
${items.map((t, i) => `${i + 1}. ${t}`).join("\n")}

For every item, in the same order, answer ok (true or false) with a short note naming the time where it fails. Judge facts only, not taste. A person turned away or out of focus is fine; a different face, outfit or package is not.
Then write fix: if any item is false, concrete instructions for the video model to avoid it on the next try; otherwise an empty string.
Return JSON: items [{item, ok, note}] and fix.`;
}

// ------------------------------------------------------------------ step 1b: the director fixes the timing of its own draft

export function revisePrompt(original: string, draft: unknown, issues: string[]): string {
  return `${original}

YOUR DRAFT (JSON)
${JSON.stringify(draft)}

THE DRAFT BREAKS THESE RULES:
${issues.map((x) => `- ${x}`).join("\n")}

Rewrite the whole script so it follows every rule above. Fix the timing by shortening or simplifying the beats the client did not write, so every shot is fully played at natural speed. Add every missing storyboard beat as its own beat and list its id in storyboardBeatIds. Keep the story's core moment, the cast, the product and everything that already works. Return the complete JSON in the same format as the Return line above.`;
}
