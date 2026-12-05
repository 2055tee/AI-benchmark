# Director pipeline fixes

Based on `pipeline-investigation.md`. Each fix is tied to a symptom seen in the 11 s convenience-store clip.

## 0. What the investigation proves

| Symptom in the clip | Cause found in the code |
|---|---|
| The 2 s cut jumps to a different, flat shelf | `scenePrompt` says: use "cut to" for each new camera set-up so the model makes the cuts inside the take. With Seedance, the keyframe is the only image sent (`bytedance.ts:103`), so the model has never seen the close-up set and invents it. |
| The shelf, croissant glaze and Khun Lek's eyes were lost | `scenePrompt` asks an LLM to paraphrase everything into 80-180 words. `layout`, `blocking`, `performance`, `product.keyFeatures` go in as source material only. |
| The discovery beat was skipped | The storyboard text is used only in the step-1 director call (`briefBlock`). Nothing checks beat coverage, and step 1 says "DROP or MERGE beats". |
| Over-acted faces | `performance` (face choreography) is paraphrased and passed on as "Acting". |
| One camera move vs "cut to" | `VIDEO_TIPS` says ONE camera movement, `scenePrompt` says cut to. The two lines conflict. |

The keyframe wrapper already copies fields word for word, which is why the keyframes look right and the clips drift.

## Fix A: build the video prompt in code; the LLM writes only the beats

Replace the "write ONE prompt, 80-180 words" idea. Code assembles the fixed blocks verbatim, in this order, and the LLM supplies only the timed beats.

```
SCENE CONTEXT        sc place name + timeOfDay + one line from story
ACTIVE REFERENCES    cast keyFeatures + product.keyFeatures + packaging (verbatim)
LOCATION MAP         loc.layout (verbatim)
FIRST FRAME          shots[0].startState + shots[0].blocking (verbatim)
FORMAT               "One continuous take of N seconds. The camera never cuts."
BEATS                <- LLM output (below)
PERFORMANCE          each person's actingTask / performance (verbatim)
LIGHTING             loc.lighting + each shot.lighting (verbatim)
AUDIO                merged sound (verbatim)
POSITIVE LOCKS       each shot.productLook + "same set, same people, same light in every beat"
```

Sketch for `runner.ts`:

```ts
function assembleScenePrompt(s, sc, shots, loc, sheets, beats: string) {
  const cast = [...new Set(shots.flatMap(x => x.characterIds))].map(id => {
    const c = s.characters.find(x => x.id === id);
    return c ? `- ${c.name}: ${(c.keyFeatures ?? []).join(", ")}` : "";
  }).filter(Boolean).join("\n");
  return [
    `SCENE CONTEXT\n${loc.name}, ${loc.timeOfDay}.`,
    `ACTIVE REFERENCES\n${cast}\n- Product: ${s.product.name}: ${s.product.keyFeatures.join(", ")}. Packaging: ${s.product.packaging}`,
    `LOCATION MAP\n${loc.layout}`,
    `FIRST FRAME / BLOCKING\n${shots[0].startState} ${shots[0].blocking}`,
    `FORMAT\nOne continuous take of ${sc.durationSec} seconds. The camera moves in one flowing path and never cuts.`,
    `BEATS\n${beats}`,
    `PERFORMANCE\n${shots.map(x => x.performance).filter(Boolean).join(" ")}`,
    `LIGHTING\n${loc.lighting} ${shots.map(x => x.lighting).join(" ")}`,
    `AUDIO\n${[...new Set(shots.map(x => x.sound))].join("; ")}`,
    `POSITIVE LOCKS\n${shots.map(x => x.productLook).filter(Boolean).join(" ")} Same set, same people, same light in every beat.`,
  ].join("\n\n");
}
```

Remove the 80-180 word cap. Seedance works well with dense prompts, and the cap is what removed the shelf and the glaze.

## Fix B: replace `scenePrompt` with a beats-only prompt

New text for the LLM call (it returns `{ beats: string }`):

```
Write ONLY the timed beats of ONE continuous take of ${sc.durationSec} seconds for the video model
${videoModel}. The fixed blocks (set, people, product, light, sound) are added around your beats by
code, so do not repeat them, but DO name every set piece by the exact name used in the FLOOR PLAN.

THE SHOTS OF THIS SCENE, IN ORDER
${shots.map(...)}   // keep the existing list, add storyboardBeats, inFrame, productLook, cutBridge

STORYBOARD BEATS TO COVER, IN ORDER: ${beatIds and texts}

Rules
1. One continuous take. Never write "cut to". Each change of framing is a camera move that flows from
   the previous framing: pan, tilt, push-in or rack focus, with the speed stated (e.g. "pushes in
   over 3 s").
2. The set never changes. In every beat, name the set piece in frame (inFrame) and where the product
   sits on it.
3. When a person notices something, write their eyeline first, then let the camera follow their gaze to
   the object in the same move, ending with the person still in frame.
4. Performance is written as what the person is doing to the other person or the object, with the
   eye-work as the action. No expressions as instructions (no "brows shoot up", "jaw drops").
5. Every beat ends with one line: what the frame holds (who is where, what is in whose hands).
6. Cover every storyboard beat above, in order, each as its own beat. Use "0-2 s: ..." timestamps and
   make the beats fill the take.
7. Everything positive: describe what is seen, never what to avoid. Speeds in km/h, FOV in degrees.
Return JSON: beats.
```

Also remove the conflict in `VIDEO_TIPS`: the Seedance line already says ONE camera movement; change it to "one continuous camera path, no cuts", and remove "cut to" from every prompt that mentions it, including `breakdownPrompt` for shot mode.

## Fix C: changes to the director prompt (step 1) and its schema

Add these top-level and per-shot fields (all required in `directorScriptSchema`, since `claudeSchema` makes every field required):

```
storyboardBeats: [{ id, text }]        // the client's storyboard split into beats before planning
shots[].storyboardBeatIds: string[]    // which beats this shot covers
shots[].inFrame: string                // set pieces visible, with the product's exact position
shots[].productLook: string            // exact product appearance in this shot, positive words
shots[].cutBridge: string              // what is identical on both sides of the cut ("" for last shot)
shots[].actingTask: [{ characterId, direction, motive, goal, obstacle, tactic }]
shots[].camera.lens: one of 8 | 12 | 18 | 29 | 47 | 63 | 84 | 107   (FOV degrees)
```

Add these rules to `scriptPrompt`:

```
STORYBOARD FIDELITY
- When the client gives a storyboard, first split it into numbered beats in "storyboardBeats". Every
  beat must appear on screen, in order, and each shot lists the beat ids it covers. Never drop or merge
  a storyboard beat. If the story does not fit, shorten other beats and say so in "logline", never
  the client's beats. Replace the rule "DROP or MERGE beats" with "merge only beats the client did
  not write".
- A discovery beat (someone notices something) is shown by the look, then the object, in ONE camera
  move that follows the eyeline. The discovered object is visible in the shot before the discovery.

CAMERA
- Beats in the same place and moment are ONE shot with one continuous camera path (start framing,
  move with speed, end framing). Split into shots only at a change of place or time.
- Replace "exactly ONE camera movement" with "one continuous camera path, no cuts".

CONTINUITY FIELDS
- "inFrame" names the set pieces visible, exactly as in the location's layout, with the product's tier
  or position. A close-up shows the same set piece from nearer.
- "productLook" copies the product's keyFeatures into the shot in positive words, in full.
- "cutBridge" lists the set piece, product state and hand/body positions that match across a cut.

ACTING
- "actingTask" gives each person a direction, motive, goal, obstacle and tactic. The tactic is what
  they do to the other person or the object, with the eye-work named as action. "performance" holds
  gaze and gestures only, never expression lists. Every person in frame has a task.

WRITING
- Write every field as what is visible, never what to avoid.
```

## Fix D: a deterministic storyboard coverage check (no extra LLM call)

Because the director now returns `storyboardBeats` and `storyboardBeatIds`, coverage is a plain code check beside `timingIssues()` in `script.ts`:

```ts
export function coverageIssues(s: DirectorScript): string[] {
  const covered = new Set(s.shots.flatMap(x => x.storyboardBeatIds));
  const missing = s.storyboardBeats.filter(b => !covered.has(b.id));
  const out = s.shots.flatMap(x => x.storyboardBeatIds).filter(id => !s.storyboardBeats.some(b => b.id === id));
  return [
    ...missing.map(b => `Storyboard beat ${b.id} is not in any shot: "${b.text}". Add it as its own beat.`),
    ...out.map(id => `A shot lists beat id ${id}, which is not in storyboardBeats.`),
  ];
}
```

Feed these into the existing `revisePrompt` pass together with `timingIssues()`.

## Fix E: small fixes

- `service.ts:45`: `sceneMaxSec: Math.min(15, ...)` caps a scene take at 15 s. Seedance allows 30 s. Raise it for ByteDance (e.g. 20 to 30) so a whole same-place scene can be one take.
- `gemini.ts` `omniInput()`: labels like "the location" and "storyboard: ..." get "same face, hair, body and wardrobe". Use a different sentence for locations and storyboard frames ("same place, layout and light").
- `makeClip()`: on the Seedance keyframe rung, set `needsIdentityText` true so the identity text is sent, since the reference images are not.

## Order of work

1. Fix A and B (stops the "cut to" and the lost fixture and product details). This is the biggest change.
2. Fix C and D (stops dropped beats, adds acting and continuity fields).
3. Fix E.
4. Re-run the same brief, and check frames at 2 s, 5 s and the end against the storyboard.
