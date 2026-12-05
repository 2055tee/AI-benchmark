# Director pipeline investigation: where the plan gets lost before the video model

Date: 2026-12-05. Investigation only; no source file was changed.
Scope: how the director's JSON becomes the video prompt (Seedance / Gemini Omni) and the keyframe prompt.
Not done: I did not open a stored scene prompt from `data/app.db` to diff it against its script JSON.

All paths are relative to the repo root. Line numbers are as of this date.

---

## 1. Where the director prompt is defined, and which model and parameters call it

**Prompt text:** `src/lib/director/prompts.ts`
- `DIRECTOR_SYSTEM` (line 12)
- `scriptPrompt(b, style, range, uploads)` (line 53)
- `revisePrompt(original, draft, issues)` (line 333), the one revision pass

```ts
export const DIRECTOR_SYSTEM =
  "You are an award-winning commercial director and editor working inside an AI ad-production pipeline. " +
  "You plan ads shot by shot like a real film shoot, and you check the work of image and video models against your plan. " +
  "Follow the instructions exactly. When asked for JSON, reply with a single JSON object and nothing else.";
```

The last lines of `scriptPrompt` define the JSON the director returns:

```
Return JSON with: title, logline, tagline (short end line), grade, story {hook, build, payoff, close}, product {name, description, packaging, keyFeatures}, characters [{id, name, role, appearance, wardrobe, keyFeatures}], locations [{id, name, description, timeOfDay, layout, lighting}], props [{id, name, description, hero}], shots [{id, beat ("hook" | "build" | "payoff" | "close"), durationSec, screenSec, editIn, actionSec, locationId, characterIds, propIds, productVisible, action, performance, blocking, camera {angle, lens, framing, movement}, lighting, sound, startState, endState, cutToNext, cutNote}].
```

**The call:** `src/lib/director/runner.ts`, `doScript()` (line 311) via `structured()` (line 188).

```ts
// runner.ts:188
async function structured<T>(ctx: Ctx, stepId: string, schemaName: string, prompt: string, schema: z.ZodType<T>, images: VideoImage[], mockCtx: object) {
  const a = getAdapter(ctx.cfg.vendors.script);
  const r = await a.generateStructured({ system: P.DIRECTOR_SYSTEM, prompt, schemaName, images, signal: ctx.signal, ctx: { runId: ctx.runId, nodeId: stepId }, meta: { director: mockCtx } }, schema);
  return { output: r.data, costUsd: r.costUsd, mock: r.mock };
}
```

```ts
// runner.ts:311-343 (the draft, the single revision, the final script)
  const prompt = P.scriptPrompt(ctx.brief, ctx.cfg.style, ctx.cfg.shotSec, { product: up.product.length, characters: up.characters.length, locations: up.locations.length });
  const images = [
    ...up.product.map((x) => readImage(uploadImg(x), "client product photo")),
    ...up.characters.map((x, i) => readImage(uploadImg(x), `client character photo ${i + 1}`)),
    ...up.locations.map((x, i) => readImage(uploadImg(x), `client location photo ${i + 1}`)),
  ];
  ...
  const draft = await step(ctx, { key: "script:draft", step: "script", vendor: ctx.cfg.vendors.script, model: ctx.cfg.models.script, prompt, estUsd: textEst(ctx, 5000, 9000) }, async (id) => {
    const res = await structured(ctx, id, "director_script", prompt, directorScriptSchema, images, mockCtx);
    return { ...res, output: normalizeScript(res.output, ctx.cfg.shotSec) };
  });
  // step 1b: real-time timing. One revision by the director if its draft rushes beats or breaks the length
  let script = draft.output;
  const issues = timingIssues(script, budget);
  if (issues.length) {
    const rp = P.revisePrompt(prompt, script, issues);
    ...
  }
  const remaining = timingIssues(script, budget);
  const final = enforceTiming(script, ctx.cfg.shotSec, budget);
```

**Model and parameters.** The vendor is `ctx.cfg.vendors.script` (chosen per run). With Claude, `src/config/models.ts:48`:

```ts
anthropic: {
  text: { id: "claude-opus-5-5", label: "Claude Opus 5.5", pricing: { inPerMTok: 4, outPerMTok: 20 } },
```

`src/lib/providers/anthropic.ts`, `rawStructured()` (line 79):

```ts
const stream = this.client().messages.stream(
  {
    model,
    max_tokens: 32000,
    system: req.system,
    messages: [{ role: "user", content: userContent(req) }],
    output_config: { format: { type: "json_schema", schema: claudeSchema(jsonSchema) as Record<string, unknown> } },
  },
  { signal: req.signal },
);
```

No `temperature` is set. The comment above the function says thinking is always on for Opus 5.5.
The JSON shape is `directorScriptSchema` in `src/lib/director/schemas.ts:18` (every field required).

---

## 2. How the director's JSON becomes the video prompt

**The director does not write the video prompt.** A separate LLM call (same `ctx.cfg.vendors.script` model, same `structured()` helper) writes it after the script is done. Which call depends on `cfg.unit`. It defaults to `"scene"` in `src/lib/director/service.ts:45`:

```ts
unit: req.unit === "shot" ? "shot" : "scene",
sceneMaxSec: Math.min(15, vp.maxClipSec ?? 15),
```

Both paths meet in `unitPrompt()`, `src/lib/director/runner.ts:635`:

```ts
/** The prompt sent to the video model for one unit (shot or scene). */
async function unitPrompt(ctx: Ctx, s: DirectorScript, bd: Breakdown, refs: RefSet, u: ScriptShot): Promise<string> {
  if ((u as Scene).shotIds) return P.videoPrompt(await scenePromptFor(ctx, s, refs, u as Scene), u, "");
  const i = s.shots.findIndex((x) => x.id === u.id);
  const plan = shotPlan(bd, u, i);
  return P.videoPrompt(plan.videoPrompt, u, plan.continuityOut);
}
```

### 2a. Scene mode (default): `scenePromptFor()` -> `scenePrompt()`

`src/lib/director/runner.ts:611`:

```ts
/** The video prompt of one take (scene mode), written by the script model from the scene's shots. */
async function scenePromptFor(ctx: Ctx, s: DirectorScript, refs: RefSet, sc: Scene): Promise<string> {
  const shots = sc.shotIds.map((id) => s.shots.find((x) => x.id === id)!).filter(Boolean);
  const sheets = Object.fromEntries(Object.entries(refs.sheets).map(([id, x]) => [id, x.sheet]));
  const prompt = P.scenePrompt(sc, shots, s, sheets, ctx.cfg.vendors.video, ctx.cfg.models.video, ctx.cfg.style);
  const r = await step(ctx, { key: `sceneprompt:${sc.id}`, step: "breakdown", item: sc.id, vendor: ctx.cfg.vendors.script, model: ctx.cfg.models.script, prompt, estUsd: textEst(ctx, 3000, 800) }, (id) =>
    structured(ctx, id, "director_sceneprompt", prompt, scenePromptSchema, [], { shotIds: sc.shotIds }),
  );
  return r.output.videoPrompt;
}
```

The output schema (`schemas.ts:135`) is only `z.object({ videoPrompt: s() })`.

The prompt text, `src/lib/director/prompts.ts:294` (`scenePrompt`):

```ts
export function scenePrompt(sc: { id: string; durationSec: number }, shots: ScriptShot[], s: DirectorScript, sheets: Record<string, string>, videoVendor: Vendor, videoModel: string, style: DirectorStyle): string {
  const cast = [...new Set(shots.flatMap((x) => x.characterIds))]
    .map((id) => {
      const c = s.characters.find((x) => x.id === id);
      return c ? `- ${c.name}: ${sheets[id] ?? `${c.appearance}; wardrobe: ${c.wardrobe}`}` : "";
    })
    .filter(Boolean)
    .join("\n");
  const loc = s.locations.find((l) => l.id === shots[0].locationId);
  return `Write ONE prompt for the video model to film scene ${sc.id} as a single continuous take of ${sc.durationSec} seconds. The take starts from the first frame image (the keyframe of ${shots[0].id}).

VIDEO MODEL: ${videoModel}. ${VIDEO_TIPS[videoVendor] ?? ""}
${styleLine(style)}

PLACE: ${loc ? `${loc.name}: ${loc.description}, ${loc.timeOfDay}${loc.layout ? `\nFLOOR PLAN (fixed, every cut is filmed in this same set): ${loc.layout}` : ""}${loc.lighting ? `\nLIGHTING (fixed): ${loc.lighting}` : ""}` : shots[0].locationId}
PEOPLE
${cast || "- (no people)"}
PRODUCT: ${s.product.name}. ${s.product.description}${s.product.packaging ? `\nPACKAGING (exact, every unit, every frame): ${s.product.packaging}` : ""}

THE SHOTS OF THIS SCENE, IN ORDER
${shots.map((x, i) => `${i + 1}. ${x.id}, ${x.actionSec ?? x.screenSec ?? x.durationSec} s at natural speed (${x.screenSec ?? x.durationSec} s on screen): ${x.action} Camera: ${x.camera.framing}, ${x.camera.angle}, ${x.camera.movement}. ${x.blocking ? ` Blocking: ${x.blocking}.` : ""}${x.performance ? ` Acting: ${x.performance}` : ""} Ends on: ${x.endState}`).join("\n")}

Write the take as beats in time order with approximate times ("0-2 s: ...; then cut to a close-up of ...; 3-5 s: ..."). Start the first beat within the first 0.5 s and give every beat exactly its natural duration from the list, so all beats fit in the first ${shots.reduce((a, x) => a + (x.screenSec ?? x.durationSec), 0).toFixed(1)} s of the take; do not stretch beats to fill the take. Use "cut to" for each new camera set-up so the model makes the cuts inside the take; the storyboard images show each set-up, and every set-up is in the SAME set (same floor plan, same set pieces in the same places, same light). Keep every piece of acting exactly as written, natural and not exaggerated. Nothing unrealistic: food never touches bare ground, concrete or dirty surfaces, objects keep their real size. The same people, outfits and product packaging appear throughout, exactly as in the references. Real-time speed unless a beat says slow motion. Ambient sound and sound effects only: no dialogue, no voice-over, no music, no on-screen text. 80-180 words.
Return JSON: videoPrompt.`;
}
```

`VIDEO_TIPS` (`prompts.ts:226`), vendor-specific lines that are inserted into this prompt:

```ts
const VIDEO_TIPS: Partial<Record<Vendor, string>> = {
  bytedance:
    "Seedance refuses any input image that shows a realistic person, so it may get the keyframe, only product/prop images, or no image at all. The videoPrompt must therefore describe every visible person in a short identity phrase (age, hair, skin, wardrobe) every time, and describe the place. Write the motion in time order with ONE camera movement.",
  gemini:
    "Gemini Omni starts the clip from the keyframe and also sees the reference images. Keep the videoPrompt focused on motion in time order, ONE camera movement, and ambient sound; do not re-describe what the keyframe already shows in detail.",
};
```

Note: the `VIDEO_TIPS` text tells the model for Seedance to give "ONE camera movement" and for Gemini not to re-describe the keyframe, while the scene prompt asks for "cut to" beats. These two instructions pull against each other.

### 2b. Shot mode: step 4 `breakdownPrompt()`

`src/lib/director/runner.ts:427` (`doBreakdown`) calls `P.breakdownPrompt(...)`, one call for all shots (`schemas.ts:102` `breakdownSchema` = `shots[{ shotId, keyframePrompt, videoPrompt, continuityIn, continuityOut }]`).

`src/lib/director/prompts.ts:233`:

```ts
export function breakdownPrompt(s: DirectorScript, sheets: Record<string, string>, videoVendor: Vendor, videoModel: string, style: DirectorStyle): string {
  const cast = s.characters.map((c) => `- ${c.id} ${c.name}: ${sheets[c.id] ?? `${c.appearance}; wardrobe: ${c.wardrobe}`}`).join("\n") || "- (no people)";
  return `Break the director's script below into per-shot prompts for the image and video models. The ad must feel like one continuous film.

VIDEO MODEL: ${videoModel}. ${VIDEO_TIPS[videoVendor] ?? "Keep the videoPrompt short and focused on motion in time order with ONE camera movement."}
${styleLine(style)}

CHARACTER SHEETS
${cast}

SCRIPT (JSON)
${JSON.stringify({ story: s.story, product: s.product, characters: s.characters.map((c) => ({ id: c.id, name: c.name })), locations: s.locations, props: s.props, shots: s.shots }, null, 1)}

For every shot, in order, write:
- keyframePrompt: the shot's FIRST frame as one still image (its startState): who is where and what they hold, the location, the framing, angle and lens, the light. 60-120 words. Reference images of the location, the people, the product and hero props are attached to the image model, so say "the woman from the reference", "the product from the reference" rather than inventing new looks.
- videoPrompt: what happens during the generated clip (durationSec), starting from the keyframe: the action in time order with its pace (fast, explosive, snappy... or calm), the shot's performance (the exact, natural acting), ending on the endState, exactly ONE camera movement, and the ambient sound. Only the part from editIn for screenSec seconds is shown, so make sure the key moment happens there. Real-time speed unless the script says slow motion. 40-90 words. No dialogue, no voice-over, no music, no on-screen text.
- continuityIn: what must match the previous shot's last frame ("" for the first shot).
- continuityOut: what the next shot must pick up ("" for the last shot).
Return JSON: shots [{shotId, keyframePrompt, videoPrompt, continuityIn, continuityOut}], one per script shot, same ids and order.`;
}
```

In scene mode this call still runs, and its `keyframePrompt` values are used for the keyframes. Its `videoPrompt` values are not used for scene takes.

### 2c. The final wrapper, the only text copied word for word

`src/lib/director/prompts.ts:263`:

```ts
/** The text sent to the video model for a clip. */
export function videoPrompt(base: string, shot: ScriptShot, continuityOut: string): string {
  return `${base}${continuityOut ? `\nEnd the shot so that: ${continuityOut}` : ""}
Sound: ${shot.sound}. ${/slow[ -]?mo/i.test(shot.action) ? "" : "Real-time speed, no slow motion. "}No dialogue, no voice-over, no music, no on-screen text.`;
}
```

For a scene, `shot.sound` is the scene's merged sound (see `scenesOf` in section 4).

The keyframe prompt (`prompts.ts:255`) is a similar wrapper that does copy location layout, blocking, location lighting, performance, camera and light verbatim:

```ts
export function keyframePrompt(base: string, shot: ScriptShot, continuityIn: string, style: DirectorStyle, loc?: { layout?: string; lighting?: string }): string {
  return `${base}${loc?.layout ? `\nThe set (fixed floor plan, as in the location reference): ${loc.layout}` : ""}${shot.blocking ? `\nBlocking and camera position in that set: ${shot.blocking}` : ""}${loc?.lighting ? `\nLocation lighting: ${loc.lighting}` : ""}${shot.performance ? `\nActing (natural, not exaggerated): ${shot.performance}` : ""}
Camera: ${shot.camera.framing}, ${shot.camera.angle}, ${shot.camera.lens}.
Light: ${shot.lighting}.${continuityIn ? `\nContinuity from the previous shot: ${continuityIn}` : ""}
${styleLine(style)} No text, captions or logos except the product's own label.`;
}
```

So the keyframe gets the director's fields verbatim, but the video prompt does not. That asymmetry is one reason keyframes look right and clips drift.

---

## 3. Which JSON fields reach the video model, and which are dropped

Scene mode (default). "In the call" means the field is in the text sent to the LLM that writes the scene prompt (`scenePrompt`, section 2a). That LLM then writes 80 to 180 words, so nothing in the call is guaranteed to survive.

| Field | In the scene-prompt call? | Copied word for word into the final video prompt? |
|---|---|---|
| `locations[].layout` | Yes, `FLOOR PLAN (fixed, ...)` | No, paraphrased by the LLM |
| `locations[].lighting` | Yes, `LIGHTING (fixed)` | No, paraphrased |
| `locations[].description`, `timeOfDay` | Yes | No |
| `shots[].blocking` | Yes, ` Blocking: ...` | No |
| `shots[].performance` | Yes, ` Acting: ...` | No |
| `shots[].startState` | **No** | No (only the first keyframe image shows the first frame) |
| `shots[].endState` | Yes, `Ends on:` | No |
| `shots[].camera` | Only `framing`, `angle`, `movement`. **`lens` is dropped.** | No |
| `shots[].lighting` (per shot) | **No** (only the location's fixed lighting) | No |
| `shots[].action` | Yes | No |
| `shots[].cutToNext`, `cutNote` | **No** | No. Used only by the stitcher for cuts between clips |
| `shots[].sound` | **No** | **Yes**, appended by `videoPrompt()` (merged per scene) |
| `product.description`, `packaging` | Yes | No |
| `product.keyFeatures` | **No** | No |
| `characters[].keyFeatures` | **No** (only the text character sheet `sheets[id]`) | Only when no person image is sent (see below) |
| `characters[].appearance`, `wardrobe` | Only as a fallback when there is no sheet | No |
| Client storyboard text (`brief.direction.storyboard`) | **No** | No |

Where `characters[].keyFeatures` do get added: `makeClip()`, `src/lib/director/runner.ts:517`.

```ts
const identity = shot.characterIds
  .map((id) => {
    const c = s.characters.find((x) => x.id === id);
    const sh = refs.sheets[id];
    return c ? `- ${c.name}: ${sh ? sh.keyFeatures.join(", ") : `${c.appearance}; ${c.wardrobe}`}` : "";
  })
  .filter(Boolean)
  .join("\n");
...
const prompt = inp.needsIdentityText && identity ? `${basePrompt}\nPeople in this shot (draw them exactly like this):\n${identity}` : basePrompt;
```

`needsIdentityText` is true only on the "references without people" and "text only" rungs of `videoLadder()`. On the first rung (keyframe + references) it is false, so the video model gets no identity text and relies on the images.

How a scene's fields are built before they reach `scenePrompt` (`src/lib/director/script.ts`, `scenesOf`):

```ts
      action: g
        .map((x, j) => `Beat ${j + 1} (${x.id}, about ${screenOf(x)} s; ${x.camera.framing}, ${x.camera.angle}, ${x.camera.movement}): ${x.action}`)
        .join(" "),
      sound: uniq(g.map((x) => x.sound)).join("; "),
      actionSec: g.reduce((a, x) => a + (x.actionSec || screenOf(x)), 0),
      blocking: g.map((x) => (x.blocking ? `${x.id}: ${x.blocking}` : "")).filter(Boolean).join(" "),
      performance: g.map((x) => (x.performance ? `${x.id}: ${x.performance}` : "")).filter(Boolean).join(" "),
      endState: last.endState,
      cutToNext: last.cutToNext,
      cutNote: last.cutNote,
```

(`scenePrompt` itself reads the individual `shots`, not these merged fields, except `sc.id` and `sc.durationSec`.)

---

## 4. How shots are grouped into takes, and the clip duration limits

**Grouping:** `src/lib/director/script.ts`, `scenesOf()`:

```ts
/** Clip length a scene needs: its planned screen time plus about 1 s of lead-in and tail (the beats are packed into the screen time). */
const sceneNeed = (screen: number) => Math.ceil(screen + 1);

/**
 * Groups the script's shots into scenes: a new scene starts at a change of place, after a dissolve
 * (a jump in time), or when the take would be longer than the video model allows.
 */
export function scenesOf(s: DirectorScript, clip: { min: number; max: number }): Scene[] {
  const groups: ScriptShot[][] = [];
  for (let i = 0; i < s.shots.length; i++) {
    const sh = s.shots[i];
    const cur = groups.at(-1);
    const prev = s.shots[i - 1];
    const screen = (cur ?? []).reduce((a, x) => a + screenOf(x), 0) + screenOf(sh);
    if (!cur || sh.locationId !== cur[0].locationId || prev?.cutToNext === "dissolve" || sceneNeed(screen) > clip.max) groups.push([sh]);
    else cur.push(sh);
  }
  return groups.map((g, k) => {
    const screen = g.reduce((a, x) => a + screenOf(x), 0);
    const last = g.at(-1)!;
    const uniq = (xs: string[]) => [...new Set(xs)];
    return {
      ...g[0],
      id: `sc${k + 1}`,
      shotIds: g.map((x) => x.id),
      durationSec: Math.min(clip.max, Math.max(clip.min, sceneNeed(screen))),
      screenSec: Math.round(screen * 10) / 10,
      editIn: 0.5,
      ...
```

Yes, there is merge logic: consecutive shots in the same `locationId` become one clip unless the previous shot's cut is a `dissolve` or the take would exceed the clip maximum.

Which units are generated (`script.ts`, `unitsOf`):

```ts
export function unitsOf(s: DirectorScript, cfg: { unit?: "shot" | "scene"; shotSec: { min: number }; sceneMaxSec?: number }): ScriptShot[] {
  return cfg.unit === "scene" ? scenesOf(s, { min: cfg.shotSec.min, max: cfg.sceneMaxSec ?? 15 }) : s.shots;
}
```

**Limits and where they are set:**

`src/lib/director/service.ts:35-48`:

```ts
const vp = MODELS[req.vendors.video].video!.pricing;
return {
  ...
  shotSec: shotRange(vp.minClipSec, vp.maxClipSec),
  maxRegenerations: 1,
  unit: req.unit === "shot" ? "shot" : "scene",
  sceneMaxSec: Math.min(15, vp.maxClipSec ?? 15),
};
```

`src/lib/director/script.ts`, `shotRange()`:

```ts
export function shotRange(minClip = 3, maxClip = 15): { min: number; max: number } {
  const min = Math.max(1, minClip);
  return { min, max: Math.max(min, Math.min(10, maxClip)) };
}
```

`src/config/models.ts`:
- Omni: `pricing: { perSecond: 0.1, minClipSec: 3, maxClipSec: 15 }` (line 58)
- Seedance: `pricing: { perSecond: 0.1512, minClipSec: 4, maxClipSec: 30 }` (line 66)

So `range.min` / `range.max` (the numbers printed in the director prompt's `durationSec` rule) are 3 to 10 for Omni and 4 to 10 for Seedance. A scene take is `min(15, maxClip)` = 15 s at most, with `min` = `shotSec.min`.

The providers clamp again: `bytedance.ts:101` `Math.min(30, Math.max(min, Math.round(req.durationSec)))`; `gemini.ts:137` `Math.min(15, Math.max(3, ...))`.

---

## 5. How the client's reference photos reach the models; are they tagged; how long is the text

**Director (script step):** photos are sent as labelled images and the prompt says they override the director's ideas. `runner.ts:314-318`:

```ts
...up.product.map((x) => readImage(uploadImg(x), "client product photo")),
...up.characters.map((x, i) => readImage(uploadImg(x), `client character photo ${i + 1}`)),
...up.locations.map((x, i) => readImage(uploadImg(x), `client location photo ${i + 1}`)),
```

The Anthropic adapter writes each label before its image (`providers/anthropic.ts:42`: `` `Image ${i + 1}${img.label ? `: ${img.label}` : ""}` ``).

The prompt side (`prompts.ts:53-66`) lists them as "CLIENT PHOTOS (hard references, they override your own ideas)".

After that, an uploaded photo is used as the reference image itself (`uploadChoice`, `runner.ts:355`, "the client's photo (hard reference, not regenerated)"). Without an upload, the pipeline generates a reference sheet and a check (`generateChecked`).

**Keyframe model:** `shotRefs()`, `runner.ts:441`, sends location, each person, product (when `productVisible`) and props, each tagged:

```ts
if (loc) out.push(readImage(loc, `the location: ${l?.name ?? shot.locationId}`));
...
if (refs.characters[id]) out.push(readImage(refs.characters[id], `the person: ${c?.name ?? id}`));
...
if (shot.productVisible) out.push(readImage(refs.product, `the product: ${s.product.name}`));
...
if (refs.props[pid]) out.push(readImage(refs.props[pid], `the prop: ${p?.name ?? pid}`));
```

**Video model, `makeClip()` and `videoLadder()` (`runner.ts:495-503`, `517-552`):**

```ts
const people = shot.characterIds.filter((id) => refs.characters[id]).map((id) => readImage(refs.characters[id], `the person: ${...}`));
const things: VideoImage[] = [];
if (shot.productVisible) things.push(readImage(refs.product, `the product: ${s.product.name}`));
const loc = refs.locations[shot.locationId];
if (loc) things.push(readImage(loc, "the location"));
```

```ts
export function videoLadder(keyframe: VideoImage | null, people: VideoImage[], things: VideoImage[], boards: VideoImage[] = []): VideoInputs[] {
  // storyboard frames (the scene's other set-ups) show people, so they go with the rungs that may show people
  const withPeople = [...boards, ...people, ...things].slice(0, 8);
  const list: VideoInputs[] = keyframe ? [{ label: boards.length ? "keyframe as first frame + storyboard" : "keyframe as first frame", firstFrame: keyframe, references: withPeople, needsIdentityText: false }] : [];
  if (people.length || boards.length) list.push({ label: "people + product references", references: withPeople, needsIdentityText: false });
  if (things.length) list.push({ label: "references without people", references: things, needsIdentityText: true });
  list.push({ label: "text only", references: [], needsIdentityText: true });
  return list;
}
```

The storyboard images are the scene's other set-up keyframes (`storyboard()`, `runner.ts:623`), labelled `storyboard: the set-up of ${id} (${framing}; ${blocking})`, at most 4.

**Gemini Omni** uses the labels, `src/lib/providers/gemini.ts:30` (`omniInput`):

```ts
const label = r.label ?? (refs.length > 1 ? `Person ${i + 1}` : "The main character");
lines.push(/^the product/i.test(label)
  ? `The product must look exactly like <IMAGE_REF_${i}>: same shape, colours, materials and label.`
  : `${label} must look exactly like <IMAGE_REF_${i}>: same face, hair, body and wardrobe.`);
```

Note: a label like "the location" or "storyboard: the set-up of s2 (...)" falls into the second branch and becomes "...must look exactly like <IMAGE_REF_n>: same face, hair, body and wardrobe." That sentence is wrong for a location or a storyboard frame.

**Seedance does not get the labels, and gets no references when there is a keyframe.** `src/lib/providers/bytedance.ts:99-104`:

```ts
/**
 * Seedance: create a task, poll until it finishes, download the video (the URL is valid 24 h).
 * A first frame and reference images cannot be combined in one request, so the shot's keyframe
 * (which already shows the cast, product and set) is used as the first frame when there is one.
 * With a first frame the ratio must be "adaptive" (it follows the image).
 */
protected async rawVideo(req: VideoRequest, model: string) {
  ...
  const content: any[] = [{ type: "text", text: req.prompt }];
  if (req.firstFrame) content.push({ type: "image_url", image_url: { url: dataUri(req.firstFrame) }, role: "first_frame" });
  else for (const r of (req.references ?? []).slice(0, 9)) content.push({ type: "image_url", image_url: { url: dataUri(r) }, role: "reference_image" });
```

So on Seedance, when the keyframe is used as the first frame, the people, product, location and storyboard references in `inp.references` are never sent. When references are sent (no first frame), they carry no tags in the request, only the order.

**Text description length:** there are three text descriptions of the references, all short:
- the character sheet (`characterSheetPrompt`, `prompts.ts:182`): one paragraph of 80 to 140 words plus 5 to 10 `keyFeatures`;
- the scene prompt's `PEOPLE` block (that sheet);
- the video prompt itself: 80 to 180 words (scene) or 40 to 90 words (shot) for everything.

---

## 6. The review step and the "corrections" text

There are two review steps that append corrections.

**Image review (reference images and keyframes):** `runCheck()` / `generateChecked()`, `src/lib/director/runner.ts:237-301`. The checking prompt is `checkPrompt()` (`prompts.ts:197`). It ends with `fix`:

```
For every checklist item, in the same order, answer ok (true or false) with a short note on what you see. Judge facts only: colours, counts, who and what is present, framing, light, style. Do not judge taste or beauty. Small differences that a viewer would not notice are ok.
Then write fix: if any item is false, concrete instructions for the image model to fix it on the next try (what to change, not what is right); otherwise an empty string.
Return JSON: items [{item, ok, note}] (one per checklist item, item = the checklist text) and fix.
```

On a fail, attempt 2 adds the fix (`runner.ts:272`):

```ts
a2 = (await gen(2, s.prompt + P.fixLine(c1.fix || c1.items.filter((x) => !x.ok).map((x) => `${x.item}: ${x.note}`).join("\n")))).output;
```

If both attempts fail, `pickPrompt()` chooses the better one (`runner.ts:284-294`).

**Clip review:** `videoCheck()` (`runner.ts:563`) samples frames every 2 s (`clipFrames(clip.path, 2)`, at most 30) and sends them with the refs to `videoCheckPrompt()` (`prompts.ts:320`):

```ts
export function videoCheckPrompt(what: string, items: string[], times: number[], refs: string[]): string {
  return `Images 1-${times.length} are frames of ${what}, sampled at these times (seconds): ${times.map((t) => t.toFixed(1)).join(", ")}.${refsLine(refs, times.length + 1)}

CHECKLIST (judge across ALL frames: one bad frame fails an item)
${items.map((t, i) => `${i + 1}. ${t}`).join("\n")}

For every item, in the same order, answer ok (true or false) with a short note naming the time where it fails. Judge facts only, not taste. A person turned away or out of focus is fine; a different face, outfit or package is not.
Then write fix: if any item is false, concrete instructions for the video model to avoid it on the next try; otherwise an empty string.
Return JSON: items [{item, ok, note}] and fix.`;
}
```

The checklist is `videoChecklist()` in `script.ts` (people match the reference, product and packaging, set keeps its floor plan, no glitches, acting, sides of frame across internal cuts, realism, real-time speed, live-action look).

How the correction is added to the next attempt, `checkedClip()` (`runner.ts:586-605`):

```ts
if (k1 && !k1.pass && ctx.cfg.maxRegenerations >= 1) {
  const fix = k1.fix || k1.items.filter((x) => !x.ok).map((x) => `${x.item}: ${x.note}`).join("\n");
  const c2 = await makeClip(ctx, s, refs, u, prompt + P.fixLine(fix), keyframe, `${prefix}:a2`, boards).catch(nonFatal);
  const k2 = c2 ? await videoCheck(ctx, s, refs, u, c2, 2, prefix).catch(nonFatal) : null;
  const score = (k: typeof k1 | null) => (k ? k.items.filter((x) => x.ok).length : -1);
  if (c2 && (k2?.pass || score(k2) > score(k1))) { chosen = c2; ... }
```

The wrapper text, `prompts.ts:268-269`:

```ts
export const fixLine = (fix: string) => `\n\nCORRECTIONS FROM THE DIRECTOR'S REVIEW OF THE LAST ATTEMPT (apply all of them):\n${fix}`;
export const noteLine = (note: string) => `\n\nHUMAN REVIEWER'S NOTE ON THE LAST VERSION OF THIS SHOT (fix this):\n${note}`;
```

Limits: `maxRegenerations: 1` (`service.ts:44`), so one retry. The correction is a paragraph added to the end of the same prompt (`prompt + P.fixLine(fix)`); the plan and prompt are not rewritten. A human note (step 9, `rerollShot`, `runner.ts:901,904`) is added the same way: `(await unitPrompt(...)) + extra`. On a re-roll, `unitPrompt` calls the scene-prompt LLM again, so the base prompt can change from run to run.

---

## 7. Where the client storyboard goes, and whether beats are checked

The brief's direction fields are in `src/lib/pipeline/types.ts` (`storyboard: string`, line 48). They are used in one place, `briefBlock()`, `src/lib/director/prompts.ts:23-43`:

```ts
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
    ...
    dir ? `\nTHE CLIENT'S OWN DIRECTION (follow it wherever it is given):\n${dir}` : "",
  ]
```

`briefBlock` is called only from `scriptPrompt()`. A search of `src/lib/director` shows no other use of `direction.storyboard`. It does not reach `breakdownPrompt`, `scenePrompt`, `keyframePrompt` or the checks.

**No check exists that every storyboard beat is in the shot list.** The only validation of the director's JSON is:
- the zod schema (shape);
- `normalizeScript()` (ids, ranges, cast cap of 3, `MAX_SHOTS` 8, last cut `none`);
- `timingIssues()` / `enforceTiming()` (timing and length only).

`timingIssues()` (`script.ts`) lists: a shot shorter on screen than its action, total action time over the ad's budget, total screen time over or well under the budget. Nothing compares the shots to the storyboard text. The step 1 prompt says "If the story does not fit the length, DROP or MERGE beats; never speed a beat up", so a beat can be dropped legitimately and silently.

For the saved croissant brief (`briefs.id` = `420b660a-57e8-4f28-a272-43c2ae41dcd2`), the storyboard has four beats: they rush in and look; they see only one chocolate croissant left and race for it; the girl wins; an employee brings a fresh batch and both enjoy it in front of the store. Nothing in the code would flag a script that omits the fresh-batch beat.

---

## Summary

### (a) The exact points where information is lost

1. **The re-summary step.** `scenePrompt()` (`prompts.ts:294`) sends the director's fields to a second LLM and asks for "80-180 words" (shot mode: "40-90 words" in `breakdownPrompt`). The director's `blocking`, `performance`, `layout`, `lighting` and `endState` go in, but only as source material to paraphrase. Only `sound` and the fix/note lines reach the video model word for word (`videoPrompt()`, `prompts.ts:263`). This is the main loss point. The keyframe wrapper (`keyframePrompt()`) is the opposite and copies those fields word for word.
2. **Fields never given to that LLM:** `startState`, per-shot `lighting`, camera `lens`, `cutNote`/`cutToNext`, `product.keyFeatures`, `characters[].keyFeatures` (except on no-image rungs), and the client storyboard text.
3. **The "cut to" instruction.** `scenePrompt` says: `Use "cut to" for each new camera set-up so the model makes the cuts inside the take`. That makes the video model re-compose the shot at each cut. At the same time the `VIDEO_TIPS` text says "ONE camera movement" (and, for Gemini, "do not re-describe what the keyframe already shows"). The two instructions conflict.
4. **Seedance drops the references and tags.** `bytedance.ts:103-104` sends either the first frame or the reference images, never both, and never the labels. With a keyframe, the storyboard frames, location plate, product and people references are discarded, leaving the paraphrase as the only description of the set and the product.
5. **Gemini mislabels non-person references.** `omniInput()` writes "...same face, hair, body and wardrobe" for any label that does not start with "the product", including "the location" and "storyboard: ...".
6. **Storyboard coverage is never checked,** and the storyboard text never goes past step 1.
7. **The review only appends a correction paragraph** (`fixLine`), once, to a prompt that has already lost the detail.

### (b) Smallest change that fixes it

Make the video prompt a **template that copies the fixed fields word for word**, and let the LLM write only the beat order and pacing:

1. In `scenePromptFor()` / `unitPrompt()`, build the final prompt in code from the script: the location `layout` and `lighting` (verbatim), the product `packaging` and `keyFeatures`, each cast member's `keyFeatures`, then for each beat its `blocking`, `performance` and `endState` (verbatim), then the existing `videoPrompt()` wrapper. Ask the LLM only for the timed beat list ("0-2 s: ...") and merge it in.
2. Change the "cut to" wording in `scenePrompt` so a camera change is described as "same set, same people, camera moves to a close-up" (never a new scene), and remove the conflict with `VIDEO_TIPS`.
3. Add a storyboard-coverage check after step 1: one cheap structured call that lists the brief's beats and says which shot covers each. If a beat is missing, include it in the existing `revisePrompt` pass (one revision already exists, so no new pass is needed).
4. Seedance: either send the identity and set text even on the keyframe rung (set `needsIdentityText` true for it), or accept that the template text in step 1 now carries the identity.
5. Gemini: label non-person references with a different sentence in `omniInput()`.

Steps 1 and 2 are the minimum. Step 3 fixes the dropped storyboard beats.

### (c) Files I would change

- `src/lib/director/prompts.ts`: `scenePrompt` (cut wording, template pieces), `breakdownPrompt` (same, for shot mode), `revisePrompt` (coverage issues)
- `src/lib/director/runner.ts`: `scenePromptFor`, `unitPrompt`, `makeClip` (identity text on the keyframe rung for Seedance), `doScript` (coverage check)
- `src/lib/director/script.ts`: a storyboard-coverage function beside `timingIssues`
- `src/lib/director/schemas.ts`: a schema for the coverage answer
- `src/lib/providers/gemini.ts`: `omniInput` (labels for location and storyboard references)
- `tests/unit/director.test.ts`: tests for the template and the coverage check
- `src/lib/providers/bytedance.ts`: only if you want Seedance to receive references alongside a first frame (its own request format may not allow that, as the comment at line 95 states)
