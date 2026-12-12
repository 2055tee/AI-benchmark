import type { Brief } from "@/lib/pipeline/types";
import type { DirectorScript, ScriptCharacter, ScriptShot } from "./schemas";
import type { DirectorStyle } from "./types";
import { ACTION_MARGIN, MAX_SHOTS, PACKSHOT_SEC, END_CARD_SEC, STEP_MIN_SEC, HANDOFF_MIN_SEC, adBudget, clipWords } from "./script";

/** What is added after the director's shots, for the length line: "(the brief is 15 s; ... are added after your shots)". */
function afterShots(b: Brief): string {
  const parts = [b.packshot ? `a ${PACKSHOT_SEC} s closing product shot` : "", b.endCard?.enabled ? `a ${END_CARD_SEC} s logo end card` : ""].filter(Boolean);
  return parts.length ? ` (the brief is ${b.durationSec} s, and ${parts.join(" and ")} ${parts.length > 1 ? "are" : "is"} added after your shots)` : "";
}

/**
 * Prompt text of the Director pipeline. Every vendor gets the same text for the same inputs. The video prompt
 * itself is written by code (assemble.ts), in the user's 7-part frame.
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
const PLAN_FIELDS = `title, logline, tagline (short end line), grade ("warm" | "cool" | "punchy" | "soft" | "neutral"), story {hook, build, payoff, close}, storyboardBeats ["b1 | text", "b2 | text", ...], product {name, description, packaging, keyFeatures}, characters [{id, name, role, appearance, wardrobe, keyFeatures}], locations [{id, name, description, timeOfDay, layout, lighting, spots ["id | name | what the camera sees there", ...]}], props [{id, name, description, hero}], avoid ["short thing the video must never show", ...]`;
const SHOT_FIELDS = `shots [{id, beat ("hook" | "build" | "payoff" | "close"), durationSec, screenSec, editIn, actionSec, actionSteps ["sec | what happens", ...], locationId, spotId, characterIds, propIds, productVisible, action, blocking, camera {angle, lens (a number of degrees: 8, 12, 18, 29, 47, 63, 84 or 107), framing, movement}, lighting, sound, startState, endState, cutToNext ("cut_on_action" | "match_cut" | "insert" | "whip_pan" | "dissolve" | "hard_cut" | "none"), cutNote, storyboardBeatIds ["b1", ...], foley ["atSec | sound", ...]}]`;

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
- The same characters carry the story through every shot.
- CAST: every person who appears on screen, other than a passer-by in the far background, is a character in "characters", however many there are (friends at a table, a shop owner, a rider): each one gets a reference image, and the video model invents anyone who has none, so a person written only into a set description comes out different in every take or not at all. In every shot "characterIds" lists every character visible in it, even sitting in the background.

STORYBOARD FIDELITY
- When the client gives a storyboard, first split it into numbered beats in "storyboardBeats", one string per beat written "id | text" (e.g. "b1 | A boy and a girl run into the store"; ids b1, b2, ...; one beat is one event the client wrote, in the client's order, in the client's own words; no "|" inside the text). Every beat appears on screen, in order, and each shot lists the beat ids it covers in "storyboardBeatIds" (a list such as ["b1", "b2"]). When the client gives no storyboard, "storyboardBeats" and every "storyboardBeatIds" are [].
- Every storyboard beat stays in the ad. When the story does not fit the length, shorten the beats you added yourself and simplify actions, and say what you shortened in "logline". Merge only beats the client did not write.
- A discovery beat (someone notices something) is shown by the look, then the object, in ONE camera move that follows the eyeline. The discovered object is visible in the shot before the discovery.

PACING (you are the editor too)
- Match the tempo to the tone and the product. Energetic, sporty briefs: quick cuts (often 1-2 s on screen), fast real-time action, dynamic camera (tracking, handheld, whip). Calm, premium or emotional briefs: longer holds (3-6 s) and slower moves. Mix lengths for rhythm: a run of quick cuts, then a held hero shot.
- QUALITY OVER QUANTITY: one or two strong shots that play out fully beat three or four rushed ones. Viewers need time to take in each moment. If the story does not fit the length, shorten the beats the client did not write and simplify actions; every beat plays at its natural speed.
- REAL-TIME ACTIONS: time every shot by acting it out. The reactions are steps too (he is surprised, then grins; she breathes out in relief): write them as what the camera sees. In "actionSteps" list EVERY physical action of the shot in order, one string per action written "sec | what happens" (e.g. "1.5 | she pulls the fridge door open and the cold mist rolls over her face"), where sec is how long that action really takes when a real person does it at natural speed. Picture it with a stopwatch: a person turns, looks, reaches, grips, lifts; acting needs a beat for the reaction to show (surprise, a grin, relief). Each step takes at least ${STEP_MIN_SEC} s, and anything passing from one person to another (offer, the other reacts, takes it) at least ${HANDOFF_MIN_SEC} s. Typical: walking in and spotting something ~2 s; opening a fridge door ~1 s; two people grabbing for the same item and one winning ~4-5 s; a bite, chew and reaction ~3 s. actionSec = the sum of the steps and covers EVERYTHING the action text describes: an action that is not in the steps does not fit in the shot. The code adds the steps up itself and uses that sum, so a step written too short only hides a shot that will be cut off. Video models play actions slower than real life, so screenSec is at least ${ACTION_MARGIN} x actionSec (a 3 s bite gets about 3.6 s on screen): the action fills about 80% of the shot and its end is never cut off.
- WHAT FITS: before writing the shots, add up the actions you want (each x ${ACTION_MARGIN}) and compare with the length below. If they do not fit, drop or simplify the beats you added yourself; never rush a beat to make it fit.
- Give the story's core moment (the conflict, the payoff) the most screen time.
- Every shot must PLAY: it ends only after its action has landed and the viewer has read it. Every shot ends after its own action has landed, except a cut on action that the next shot completes. Quick flash cuts (under 1 s) are only for pure energy inserts with no story in them.
- Plan a little slack: video models are slower than your timestamps, and the editor will trim each clip after watching it.
- SCENES: beats in the same place and continuous moment are ONE shot with one continuous camera path (start framing, a move with its speed, end framing), and the video model films that shot as one take (so motion, light and sound flow). Split into shots only at a change of place or a jump in time, and use a dissolve or a hard cut there. Keep one place continuous rather than hopping between places.
- Everything plays at real-time speed. Use slow motion only when you mean it, for one beat, and write "slow motion" in that shot's action.
- Use 2 to ${MAX_SHOTS} shots. Every shot costs a full generated clip however short it is on screen, so do not add shots that do not earn their place.

SHOTS
- screenSec: how long the shot stays on screen in the edit (any length from 0.5 s; your call).
- HARD LENGTH LIMIT: the screenSec of all shots add up to between ${adBudget(b).min} and ${adBudget(b).max} seconds, and the sum stays at or under ${adBudget(b).max} s${afterShots(b)}; up to 2 s shorter is fine. Check the sum before you answer.${b.packshot ? `\n- CLOSING PRODUCT SHOT: after your last shot the editor adds a ${PACKSHOT_SEC} s product shot made from the client's real product photo (a slow push-in on the product). Do not end on a static product packshot yourself: let your last shot lead into it (the product in use, a reaction, or the product being set down or picked up).` : ""}
- durationSec: the clip the video model generates, a whole number of seconds from ${range.min} to ${range.max}, at least editIn + screenSec. Use the SHORTEST clip that fits: you pay for every generated second, so do not pad (editIn of about 0.5-1 s is enough lead-in).
- editIn: the second in the generated clip where the part kept on screen starts. Time the action so the moment you want falls inside editIn .. editIn + screenSec (e.g. a 1 s shot of a foot strike: durationSec ${range.min}, the strike at 1.5 s, editIn 1.0, screenSec 1.0).
- WRITE SHORT AND CONCRETE: every field below is read by image and video models, which drop what does not fit. Concrete, visible facts in few words; the word limits are hard limits.
- "action" (at most 60 words): what happens in the clip, in time order with timestamps in seconds of the clip (e.g. "1.0-2.5 s: ..."), following your actionSteps; no timestamped part is shorter than 1.5 s (group quick actions into one part). The action that matters happens inside editIn .. editIn + screenSec, the part that is shown.
- Emotional beats are shot close enough to read the face (medium close-up or closer) and get time to land.
- lighting (at most 25 words): source, direction, quality, colour temperature (e.g. "low warm sun from frame left, 4000 K, soft fill from the white wall").
- camera: angle (at most 8 words); lens as a field of view in degrees (one of 8, 12, 18, 29, 47, 63, 84, 107); framing (at most 12 words, e.g. "medium two-shot, waist up"); movement in at most 15 words, one continuous camera path with no cuts and its speed (e.g. "static", "handheld push-in at 3 km/h to a close-up"). Every move follows an action or a gaze.
- startState and endState (at most 40 words each): the first and last frame: who is where (frame left/right), what each hand holds, the product's state.
- Continuity: the next shot's startState continues this shot's endState (same wardrobe, same props in the same hands, same side of frame), unless the cut is a dissolve to a new time or place.
- sound (at most 15 words): the ambient sound of the place. The ad has no dialogue, voice-over or music.
- On-screen text is limited to the product's own label.

SET, BLOCKING AND CONTINUITY (plan the shoot like a real production, before any shot)
- For every location write a floor plan (layout, at most 100 words) that never changes: where each set piece the story uses stands, in plain positions (left wall, behind the counter, on the pavement in front), and the clear space where the action happens. Name each set piece once and keep calling it the same thing. The location's lighting is written once (at most 40 words); every shot there keeps it.
- SPOTS: in every location, "spots" lists the places inside it where the camera works, one per set piece the action happens at, written "id | name | what the camera sees there" (e.g. "fridge | the glass-door drinks fridge | medium view from the pavement facing the fridge, the shop counter at back left"; ids are short lowercase words). Each one gets its own reference picture, so the closer shots have a view of that part of the set. 1 to 4 spots per location.
- spotId (every shot): the spot where that shot is filmed. One video take is filmed at ONE spot: when the action moves from one spot to another (from the fridge to the table), end the shot and start the next one at the new spot with a cut; never walk the camera from one spot to another inside a shot.
- blocking (every shot, at most 40 words): where each person and the product are in the floor plan, and where the camera stands and faces. Consecutive shots in one place agree: people do not jump to another place between cuts unless the action moves them there.
- foley (at most 3 per shot; [] when there is nothing to hear): "atSec | sound", atSec from the start of that shot's action, one specific sound (e.g. "1.2 | the cap pops off with a sharp hiss").
- avoid (at most 5, each at most 10 words): concrete things the video must never show, taken from the brief's own rules (e.g. "a bottle held by the neck"). [] when the brief has none.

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
${clipWords(l.description, 60)}
Time of day: ${clipWords(l.timeOfDay, 15)}.${l.layout ? `\nFloor plan (this is the set every shot is filmed in): ${clipWords(l.layout, 110)}` : ""}${l.lighting ? `\nLighting: ${clipWords(l.lighting, 40)}` : ""}
A wide establishing view of the empty location at eye level that clearly shows the set pieces of the floor plan where the action happens, each in its planned place and form. No people, no text.
${styleLine(style)}`;
}

/** A closer view of one spot of a location, made from the wide location plate so the set stays the same. */
export function spotRefPrompt(l: DirectorScript["locations"][number], spot: { name: string; view: string }, style: DirectorStyle): string {
  return `Location reference, close view for an ad shoot: ${spot.name} in ${l.name}.
The attached image is the wide view of this same place: keep everything exactly as it is there (the same set pieces, their model, size, number of doors, colours, materials, branding and position, the same light and time of day) and show it from closer: ${spot.view}.
Eye level, the empty set where the action happens. No people, no text.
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

For every checklist item, in the same order, answer ok (true or false) with a short note on what you see. Judge only the checklist, facts only: who and what is present, counts, framing, style. Do not judge taste or beauty. Small differences that a viewer would not notice are ok.
Then write fix: if any item is false, concrete instructions for the image model to fix it on the next try (what to change, not what is right); otherwise an empty string.
Return JSON: items [{item, ok, note}] (one per checklist item, item = the checklist text) and fix.`;
}

export function pickPrompt(what: string, spec: string, items: string[], refs: string[] = []): string {
  return `Image 1 (A) and Image 2 (B) are two attempts at ${what}. Neither passed every check.${refsLine(refs, 3)}

PLAN
${spec}

CHECKLIST
${items.map((t, i) => `${i + 1}. ${t}`).join("\n")}

Choose the attempt that matches the plan better: first the product (items starting "PRODUCT:"): an attempt whose product matches the references beats one whose product is wrong, whatever else; then the number of checklist items it gets right, then how serious its mistakes are (a wrong person is worse than a small lighting difference), then overall quality.
Return JSON: better ("A" or "B") and reason (one sentence).`;
}

// ------------------------------------------------------------------ step 5: the storyboard (replaces per-shot keyframes)

/** How a storyboard panel is drawn: a sketch, so the video model takes only staging and framing from it, never the look. */
export const SKETCH_STYLE =
  "Drawn as a classic film storyboard: loose grey marker and pencil sketch on white paper, clean confident lines, simple grey shading only to show where the light comes from. No colour, no photographic or painted rendering, no text or captions except the panel numbers.";

/**
 * One panel's description, written by code from the script (the breakdown call that wrote it is gone, 2026-12-08):
 * framing, the opening moment in a sentence, and the camera move as an arrow. About 40 words.
 */
export function panelLine(s: DirectorScript, shot: ScriptShot, k: number): string {
  const loc = s.locations.find((l) => l.id === shot.locationId);
  const move = /static|locked|still|none/i.test(shot.camera.movement) ? "" : ` Camera move as an arrow: ${clipWords(shot.camera.movement, 10)}.`;
  return `Panel ${k} (${shot.id}, ${loc?.name ?? shot.locationId}): ${clipWords(shot.camera.framing, 12)}, ${clipWords(shot.camera.angle, 8)}. ${clipWords(shot.startState, 25)}${move}`;
}

/** The grid a storyboard of n panels is drawn in: square (rows = columns), so each panel has the video's shape. */
export function boardGrid(n: number): { rows: number; cols: number } {
  const k = n <= 1 ? 1 : n <= 4 ? 2 : 3;
  return { rows: k, cols: k };
}

/**
 * The image prompt for one storyboard sheet: every shot of the ad (up to 9) as numbered panels in reading order,
 * in sketch style, with the people, product and places drawn after the attached references.
 */
export function storyboardSheetPrompt(s: DirectorScript, shots: ScriptShot[], first: number, aspectRatio: string, total: number): string {
  const { rows, cols } = boardGrid(shots.length);
  const blank = rows * cols - shots.length;
  return `A storyboard sheet for a ${s.product.name} commercial: ${rows} rows x ${cols} columns of equal panels, each panel in the ${aspectRatio} frame shape, with thin black panel borders and even white gutters between panels. A small panel number in the top-left corner of each panel, numbered ${first} to ${first + shots.length - 1} in reading order (left to right, then top to bottom)${blank ? `; the last ${blank} panel${blank > 1 ? "s stay" : " stays"} empty white` : ""}.${total > shots.length ? ` This sheet is part of a ${total}-panel storyboard.` : ""}
The panels tell the ad in order, one panel per shot, each showing the opening of its shot:
${shots.map((sh, i) => panelLine(s, sh, first + i)).join("\n")}
The same people, the same product and the same places in every panel, drawn after the reference images (same hair, build and wardrobe; the product's real shape and label layout; the same set layout). Keep each person's screen side and eye line consistent from panel to panel.
${SKETCH_STYLE}`;
}

/** One storyboard panel drawn on its own (a human asked for a new one), in the same style as the sheet. */
export function storyboardPanelPrompt(s: DirectorScript, shot: ScriptShot): string {
  return `One storyboard panel for a ${s.product.name} commercial, filling the whole image (no border, no number), in the same drawing style as the attached storyboard sheet. It shows the opening of the shot:
${panelLine(s, shot, 1).replace(/^Panel 1 /, "")}
The people, product and place are drawn after the reference images.
${SKETCH_STYLE}`;
}

export const fixLine = (fix: string) => `\n\nCORRECTIONS FROM THE DIRECTOR'S REVIEW OF THE LAST ATTEMPT (apply all of them):\n${fix}`;
/** A box on the frame in words: "the upper left of the frame (a small area)". */
export function boxWhere(b: { x: number; y: number; w: number; h: number }): string {
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  const v = cy < 1 / 3 ? "upper" : cy > 2 / 3 ? "lower" : "middle";
  const h = cx < 1 / 3 ? "left" : cx > 2 / 3 ? "right" : "centre";
  const spot = v === "middle" && h === "centre" ? "the centre" : v === "middle" ? `the middle ${h}` : `the ${v} ${h === "centre" ? "centre" : h}`;
  const area = b.w * b.h;
  return `${spot} of the frame (${area < 0.04 ? "a small area" : area < 0.2 ? "a medium area" : "a large area"})`;
}

/** Where a reviewer's note points: "at 3.2 s of the clip, in the upper left of the frame (a small area)". */
export function noteWhere(d: { clipTimeSec?: number; box?: { x: number; y: number; w: number; h: number } } = {}): string {
  return [d.clipTimeSec != null ? `at ${d.clipTimeSec} s of the clip` : "", d.box ? `in ${boxWhere(d.box)}` : ""].filter(Boolean).join(", ");
}

export const noteLine = (note: string, d?: { clipTimeSec?: number; box?: { x: number; y: number; w: number; h: number } }) => {
  const where = noteWhere(d);
  return `\n\nHUMAN REVIEWER'S NOTE ON THE LAST VERSION OF THIS SHOT (fix this${where ? `; the problem was ${where}` : ""}):\n${note}`;
};

/** Every open note of one scene, for its one re-roll: a single note reads as before, several as a numbered list. */
export function notesLine(notes: { text: string; detail?: { clipTimeSec?: number; box?: { x: number; y: number; w: number; h: number } } }[]): string {
  if (notes.length === 1) return noteLine(notes[0].text, notes[0].detail);
  const lines = notes.map((n, i) => {
    const where = noteWhere(n.detail);
    return `${i + 1}. ${n.text}${where ? ` (the problem was ${where})` : ""}`;
  });
  return `\n\nHUMAN REVIEWER'S NOTES ON THE LAST VERSION OF THIS SHOT (fix all of them):\n${lines.join("\n")}`;
}

// ------------------------------------------------------------------ step 8: edit (the editor watches the footage)

export function editPrompt(sh: ScriptShot, prev: ScriptShot | null, next: ScriptShot | null, times: number[], clipSec: number, maxSec: number): string {
  return `You are the editor. Images 1-${times.length} are frames of the generated clip for shot ${sh.id}, at these times (seconds): ${times.map((t) => t.toFixed(2)).join(", ")}. The clip is ${clipSec.toFixed(2)} s long.

SHOT PLAN
- Beat: ${sh.beat}. Planned action: ${clipWords(sh.action, 70)}
- Planned on screen: about ${sh.screenSec} s (planned start ${sh.editIn} s), but the model's timing rarely matches the plan: decide from the frames.
- The key action takes about ${sh.actionSec ?? sh.screenSec} s at natural speed: keep ALL of it, never a sped-up or chopped version.
- Cut in from the previous shot: ${prev ? `${prev.cutToNext.replace(/_/g, " ")} (${prev.cutNote || "no note"}); previous shot ends on: ${clipWords(prev.endState, 30)}` : "this is the first shot"}
- Cut out to the next shot: ${next ? `${sh.cutToNext.replace(/_/g, " ")} (${sh.cutNote || "no note"}); next shot starts on: ${clipWords(next.startState, 30)}` : "this is the last shot (hold it so the ad can end)"}

Choose the part (or parts) of the clip to keep:
- Usually one continuous piece. You may keep up to 3 pieces in order when the take has its own internal cuts (the picture changes set-up) and a beat in between must go to respect the length: cut at those internal cuts or to skip a glitch, and keep every piece a whole action.
- Start just before the key motion begins (or on the motion, for a cut on action coming in). Skip dead frames where nothing happens.
- End only after the key action has fully landed and read (e.g. the hand has the pack, the bite is taken, the reaction shows), plus a short beat. Never cut it off halfway, unless the next shot is a cut on action that continues it.
- Skip frames with visible glitches (objects appearing or duplicating, melting hands or faces, sudden jumps).
- HARD LIMIT: all pieces together at most ${maxSec.toFixed(1)} s (the ad has a fixed length). Shorter is fine once the action has landed. Stay inside the clip.
Return JSON: segments [{editIn (seconds from the clip start), screenSec (seconds kept)}] in time order, and reason (one sentence on what is kept and why it ends there).`;
}

export function videoCheckPrompt(what: string, items: string[], times: number[], refs: string[]): string {
  return `Images 1-${times.length} are frames of ${what}, sampled at these times (seconds): ${times.map((t) => t.toFixed(1)).join(", ")}.${refsLine(refs, times.length + 1)}

CHECKLIST (judge across ALL frames: one bad frame fails an item)
${items.map((t, i) => `${i + 1}. ${t}`).join("\n")}

For every item, in the same order, answer ok (true or false) with a short note naming the time where it fails. Judge only the checklist, facts only, not taste; small differences a viewer would not notice are ok. A person turned away or out of focus is fine; a different face, outfit or package is not. Items starting "PRODUCT:" are strict: compare the product in the frames with the product reference photos (shape, proportions, colours, materials, logo and label); a product that changes design, colour or logo in any frame fails, even if it is small.
Then write fix: if any item is false, concrete instructions for the video model to avoid it on the next try; otherwise an empty string.
Return JSON: items [{item, ok, note}] and fix.`;
}

// ------------------------------------------------------------------ step 1b: the director fixes the timing of its own draft

// ------------------------------------------------------------------ step 9: "Fix scene" (the reviewer's notes against the script)

/** What video models get wrong, from our own runs (Omni, Seedance). A step that needs one of these is "hard". */
export const HARD_FOR_VIDEO = [
  "two or more objects held in one hand (a pinch of two bottles, a stack)",
  "a hand doing something precise while it holds something (pushing a door with the back of a hand that holds a bottle)",
  "finger-level detail (counting fingers, twisting a small cap, a precise grip)",
  "an object handed between people inside a busy beat",
  "an object that appears without being taken from a place the viewer sees",
  "the place changing inside one take (fridge, then table)",
  "more than one action at once in the same step",
];

export interface SceneFixInput {
  sceneId: string;
  logline: string;
  characters: { id: string; name: string; role: string }[];
  shots: { id: string; screenSec: number; framing: string; people: string[]; startState: string; endState: string; steps: { sec: number; what: string }[] }[];
  /** how the shot before the scene ends, and how the one after it starts (for continuity) */
  before?: { id: string; endState: string };
  after?: { id: string; startState: string };
  /** the reviewer's open notes on the scene, numbered 1.. */
  notes: { text: string; where: string }[];
  /** the video check's failed items: the scene's latest take first, then the take before it */
  failed: { take: string; items: string[] }[];
  /** the reviewer's own words ("" when none) */
  ask: string;
}

function sceneBlock(x: SceneFixInput): string {
  const shots = x.shots
    .map((sh) => {
      const hold = Math.round((sh.screenSec / ACTION_MARGIN) * 10) / 10;
      return [
        `Shot ${sh.id}: ${sh.screenSec} s on screen; its steps add up to at most ${hold} s. Framing: ${clipWords(sh.framing, 12)}`,
        `  People: ${sh.people.join(", ") || "nobody"}`,
        `  Starts: ${clipWords(sh.startState, 40)}`,
        `  Ends: ${clipWords(sh.endState, 40)}`,
        `  Steps now:`,
        ...sh.steps.map((s, i) => `  ${i + 1}. ${s.sec} | ${s.what}`),
      ].join("\n");
    })
    .join("\n\n");
  const around = [x.before ? `Before the scene, shot ${x.before.id} ends: ${clipWords(x.before.endState, 40)}` : "", x.after ? `After the scene, shot ${x.after.id} starts: ${clipWords(x.after.startState, 40)}` : ""].filter(Boolean).join("\n");
  return `THE AD: ${x.logline}

PEOPLE: ${x.characters.map((c) => `${c.name} (${clipWords(c.role, 8)})`).join("; ")}

SCENE ${x.sceneId}
${shots}
${around ? `\n${around}\n` : ""}`;
}

const hardList = () => `WHAT VIDEO MODELS GET WRONG\n${HARD_FOR_VIDEO.map((h) => `- ${h}`).join("\n")}`;

const STEP_RULES = `- A step is "sec | what the camera sees", at most 25 words, at least 1 s; sec is the natural time it takes. Name people by name.
- Easy for a video model: one object per hand; one simple hand action at a time; no finger-by-finger detail; every object used is visible from the start or taken from a place the viewer sees; nothing appears from nowhere.
- Keep what the step does in the story (who ends up with what, where everyone is), so the steps after it still follow.
- Each option is the new steps (one or two) that replace the one step; the shot's steps must still add up to at most its limit.`;

/**
 * "Fix scene", one short call: the scene's notes and failed checks against its script. It finds the steps that must
 * change, with choices for the reviewer. Nothing is saved until the reviewer picks.
 */
export function sceneReviewPrompt(x: SceneFixInput): string {
  const notes = x.notes.length ? x.notes.map((n, i) => `${i + 1}. ${n.text}${n.where ? ` (${n.where})` : ""}`).join("\n") : "(none)";
  const failed = x.failed.filter((f) => f.items.length);
  return `You review scene ${x.sceneId} of a commercial before a video model films it again. Compare the reviewer's notes and the video check with the script, and find the steps of the script that must change.

${sceneBlock(x)}
THE REVIEWER'S NOTES ON THE TAKE
${notes}

WHAT THE VIDEO CHECK FAILED
${failed.length ? failed.map((f) => `${f.take}:\n${f.items.map((t) => `- ${t}`).join("\n")}`).join("\n") : "(nothing recorded)"}
${x.ask.trim() ? `\nTHE REVIEWER ALSO ASKS\n${x.ask.trim()}\n` : ""}
${hardList()}

Find two kinds of issue, at most one per step:
- "contradiction": a note (or the reviewer's request) wants something different from what a step says (another person does it, another object, another order). Give ONE option: the step rewritten the way the note wants, made easy for a video model.
- "hard": a step (as written, or as a note wants it) needs something from the list above, so takes keep failing it. A step that failed in two takes is hard. Give THREE different options, each easy for a video model, that keep the step's purpose (e.g. another way to close the door, or the moment happens off screen).
Notes about looks only (caps on, colours, fingers, framing, glitches, condensation) are NOT issues: they stay notes for the take. List their numbers in lookNotes.

FOR EACH ISSUE
- shot, step: the shot id and the number of the step it replaces (as numbered above).
- note: the number of the note it comes from (0 when it comes from the video check or the request).
- why: at most 30 words for the reviewer, in plain words: what clashes, or what the model gets wrong.
- options: each option is a list of new steps.

RULES FOR STEPS
${STEP_RULES}

summary: at most 30 words for the reviewer. When nothing needs to change, issues is [].

Reply with JSON: {"issues": [{"shot": "${x.shots[0]?.id ?? "s1"}", "step": 1, "kind": "hard", "note": 1, "why": "...", "options": [["1.5 | ..."], ["1 | ...", "1 | ..."], ["1.5 | ..."]]}], "lookNotes": [2], "summary": "..."}`;
}

export interface BeatOptionsInput extends SceneFixInput {
  shotId: string;
  /** the step's number in its shot (1..) */
  step: number;
  /** why the step is an issue */
  why: string;
  /** the reviewer's own version of the step, to judge ("" = just make new options) */
  mine: string;
  /** options the reviewer has already seen and passed over */
  seen: string[];
}

/**
 * "Fix scene", one short call for one issue: judges the reviewer's own version of a step (easy, or too hard for a
 * video model, then with three simpler versions), or makes three new options when the reviewer wants more.
 */
export function beatOptionsPrompt(x: BeatOptionsInput): string {
  const sh = x.shots.find((s) => s.id === x.shotId);
  const beat = sh?.steps[x.step - 1];
  const seen = x.seen.length ? `\nOPTIONS THE REVIEWER ALREADY PASSED OVER (do not repeat them)\n${x.seen.map((o) => `- ${o}`).join("\n")}\n` : "";
  const task = x.mine.trim()
    ? `THE REVIEWER'S OWN VERSION OF THE STEP
${x.mine.trim()}

Judge it: hard = true when it needs anything from the list above, else false.
- Not hard: why = ""; options = ONE option: the reviewer's version written as steps, keeping their words and intent.
- Hard: why = what the model will get wrong, at most 30 words; options = THREE different versions that keep the reviewer's intent and are easy for a video model.`
    : `The reviewer wants new choices: hard = false; why = ""; options = THREE new, different versions of the step, each easy for a video model.`;
  return `A step of scene ${x.sceneId} of a commercial needs a new version before a video model films it again.

${sceneBlock(x)}
THE STEP: shot ${x.shotId}, step ${x.step}: ${beat ? `${beat.sec} | ${beat.what}` : "(missing)"}
THE ISSUE: ${x.why}
${seen}
${hardList()}

${task}

RULES FOR STEPS
${STEP_RULES}

Reply with JSON: {"hard": false, "why": "", "options": [["1.5 | ..."]]}`;
}

export function revisePrompt(original: string, draft: unknown, issues: string[]): string {
  return `${original}

YOUR DRAFT (JSON)
${JSON.stringify(draft)}

THE DRAFT BREAKS THESE RULES:
${issues.map((x) => `- ${x}`).join("\n")}

Rewrite the whole script so it follows every rule above. Fix the timing by shortening or simplifying the beats the client did not write, so every shot is fully played at natural speed. Add every missing storyboard beat as its own beat and list its id in storyboardBeatIds. Keep the story's core moment, the cast, the product and everything that already works. Return the complete JSON in the same format as the Return line above.`;
}
