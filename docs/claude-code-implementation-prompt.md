# Task for Claude Code: fix the director pipeline so video prompts keep the plan

## Before you start
1. Put these files in `docs/` of the repo (I will drop them there): `director-pipeline-fixes.md`,
   `pipeline-investigation.md`, and the two unzipped skill folders `higgsfield-seedance-prompt-writer/`
   and `higgsfield-acting-director/` (each has one SKILL.md). Read `director-pipeline-fixes.md` first:
   it has the exact prompt texts and code sketches to use. If a file is missing, ask me for it.
2. Work on a new git branch `fix/director-video-prompt`. Do not touch anything outside the files listed
   below. Make small commits per step. After each step run `tsc --noEmit` and the unit tests.

## The problem (confirmed in docs/pipeline-investigation.md)
- `scenePrompt` tells an LLM to paraphrase the plan into 80-180 words and to use "cut to", so the
  video model rebuilds the set at each cut (a different shelf), and layout, product look, acting and
  storyboard beats are lost.
- The storyboard text is used only in step 1 and no code checks that every beat appears.
- Seedance gets only the keyframe, so the video prompt text is its only description of the set.

## Steps (do them in this order)

### Step 1: a short vendor-neutral craft text (Omni is the main video model)
Create `src/lib/director/craft.ts` exporting string constants. Do NOT paste the skill files whole and
do NOT import the Seedance-specific parts: I am using Gemini Omni, and the skills were written for
Seedance. Distil only the model-agnostic ideas by these rules:
- `CRAFT_COMMON` (used for every video vendor), 300 words at most, from both skills, keeping only
  what is model-agnostic: write what is visible (never mood words); positive phrasing only; speeds
  in km/h; atmosphere in percent or metres; light source, direction and colour temperature; physics
  (mass, contact, fluids); pore-level skin and living eyes; camera as a physical object (handheld
  wobble and lag); the acting-task method (shared unspoken direction, motive, goal, obstacle, tactic,
  eye-work as action, no expression lists, every person in frame gets a task); one continuous take
  with the camera moving, a cut only at a change of place or time.
- Do NOT create `CRAFT_SEEDANCE` now. Leave a TODO comment. Seedance stays supported by the existing
  code, but gets only `CRAFT_COMMON` and the same assembled blocks.
- `CRAFT_OMNI`: only for `gemini` (Gemini Omni). Keep it light: Omni already sees the keyframe and the
  reference images (`<IMAGE_REF_n>` in `omniInput`). Do not use Seedance syntax (`@tags`). Only
  motion in time order, one continuous camera path, ambient sound plus foley, and the acting method.
Do not invent facts about the vendors. If you are unsure whether Omni supports something, leave it out
and tell me.

### Step 2: storyboard beats and new director fields (schemas + step-1 prompt)
In `schemas.ts` and `prompts.ts` add, using the field list and the prompt text in
`director-pipeline-fixes.md` section "Fix C":
`storyboardBeats`, `shots[].storyboardBeatIds`, `shots[].inFrame`, `shots[].productLook`,
`shots[].cutBridge`, `shots[].actingTask`, `shots[].foley`, and `camera.lens` as an FOV enum.
`foley` is a list of `{ atSec, sound }` (for example `{ atSec: 2.1, sound: "crisp snap of the chocolate
shell, then flaky crackle" }`) and the prompt must ask for it on every eating or handling beat.
Constraints:
- `claudeSchema` makes every field required for the model, but stored scripts (rows in `data/app.db`)
  and tests do not have the new fields. In zod use `.default(...)` so old scripts still parse, and
  normalise in `normalizeScript()`.
- Replace the rule "DROP or MERGE beats" with the storyboard fidelity rule, replace "exactly ONE camera
  movement" with "one continuous camera path, no cuts", and rewrite the "never ..." rules as positive
  wording.
- Update `normalizeScript()` so unknown beat ids are dropped and `lens` is snapped to the nearest FOV.

### Step 3: deterministic coverage check
Add `coverageIssues(script)` to `script.ts` (sketch in the fixes file, Fix D). Call it next to
`timingIssues()` in `doScript()` so that missing storyboard beats trigger the existing single
`revisePrompt` pass. Extend `revisePrompt` to list coverage issues. No new LLM call.

### Step 4: the video prompt is assembled in code
In `runner.ts` (`scenePromptFor`, `unitPrompt`) build the final video prompt with a new function
`assemblePrompt(vendor, ...)` that copies verbatim: `locations[].layout`, `locations[].lighting`,
`shots[].startState` (first shot), `shots[].blocking`, `shots[].inFrame`, `shots[].productLook`,
`product.packaging` and `keyFeatures`, each person's `keyFeatures`, `shots[].actingTask`/`performance`,
per-shot `lighting`, merged `sound`, and `foley`. The LLM writes ONLY the timed beats (new
`scenePrompt`, text in the fixes file, Fix B) and returns `{ beats: string }`.
Per vendor:
- `gemini` (Omni, the main path, build and test this first): omit the FIRST FRAME and ACTIVE
  REFERENCES identity text (Omni sees the keyframe and references), keep LOCATION MAP names, BEATS,
  PERFORMANCE, AUDIO, LOCKS.
- `bytedance` (Seedance, keep working, lower priority): use all blocks with no word cap, and include
  the identity text and the set text even when a keyframe is sent (Seedance gets only the keyframe).
Remove every "cut to" from `scenePrompt`, `breakdownPrompt` and `VIDEO_TIPS`. Give `VIDEO_TIPS` one
consistent rule: one continuous camera path, no cuts inside a take. Do not break shot mode
(`unit: "shot"`): apply the same assembly there.
Wrap the assembled text with the existing `videoPrompt()` footer, and keep `fixLine`/`noteLine`.

### Step 5: smaller fixes
- `service.ts`: raise `sceneMaxSec` for bytedance (up to 30; use the model's `maxClipSec`), keep 15
  for Omni. Check `shotRange` still gives the director sensible shot ranges.
- `gemini.ts` `omniInput()`: use a different sentence for location and storyboard references ("same
  place, layout and light as <IMAGE_REF_n>"), not "same face, hair, body and wardrobe".
- `videoChecklist()` in `script.ts`: add items "the product looks exactly as in productLook in every
  frame", "the set piece in frame matches inFrame", "the foley moments in the plan are visible on
  screen".

### Step 6: make the craft text testable
Add a config flag `useCraftText` (default true). With it off, the assembled prompt omits
`CRAFT_COMMON`, so I can generate the same scene with and without it and compare the results.

### Step 7: tests
Update `tests/unit/director.test.ts`:
- the assembled prompt for a sample script contains the location layout and productLook strings
  verbatim, and does not contain "cut to";
- `coverageIssues` flags a script missing a storyboard beat;
- an old script without the new fields still parses and assembles;
- `normalizeScript` snaps `lens` to the FOV enum.
Add a golden test for the croissant storyboard (4 beats) with a mocked director output.

## Do not
- Do not change the image/keyframe wrapper, the stitcher, or provider code other than `gemini.ts`
  `omniInput` and (if needed) `bytedance.ts` identity text.
- Do not run paid generations. Use the mock mode.

## When done
Give me: the list of changed files, the test results, one assembled Seedance prompt and one Omni
prompt for the croissant storyboard (print them, do not generate video), and anything you were unsure
about (especially Omni behaviour).
