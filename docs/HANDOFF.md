# Handoff: where AdPipe Bench stands (end of 2026-12-01)

## START HERE (end of 2026-12-01)
- **State:** nothing running; app server STOPPED. Start: `npm run build && npx next start -p 3100`, open `/director`.
- **Mock mode is OFF**: every run started in the app is real and paid. State the estimate before any run. Real runs started by
  Claude may be blocked by the permission classifier unless the user explicitly confirms that run ("yes, run it").
- **Budget:** $35/month. December real spend ≈ **$26.92** (app figure) → **≈ $8.08 left**. Next full croissant run ≈ $4.64.
- **Tests:** `npm test` → 95 passing; `npx tsc --noEmit -p .` and `npm run lint` clean. Nothing committed to git (ask first).
- **Best run so far:** croissant `836d2d32…` (Claude → GPT Image → Omni, scenes): 13.9 s, $5.62. Story plays fully, realistic,
  pack consistent; issues: shelf turned into a counter between cuts, positions jumped, croissant drift inside the pack,
  garbled label text, all 4 video takes failed their checks (re-takes cost ~$1.70 and did not help).

### How the Director pipeline works now (scene mode, default)
1. Script: super specific: story arc, `actionSec` (natural action time), `performance` (visible acting), per-location
   `layout` (floor plan) + `lighting`, per-shot `blocking` (people/product/camera in the floor plan), `grade`, realism +
   casting + film-grammar rules, product `packaging`. Draft → `timingIssues` → ONE director revision → `enforceTiming`.
2. References: client uploads used as-is; others generated, checked (with the client photo as compare), 1 retry, pick better.
3. Keyframes: one per camera set-up, checked (set/floor plan, blocking, acting, packaging, realism, sides of frame).
4. Video: one continuous take per scene (`scenesOf`; take = screen time + 1 s), first frame = scene's first keyframe, the
   scene's other keyframes as storyboard refs; video check on frames vs references, 1 re-take, keep the better.
5. Editor: watches each take (frames every 0.25 s), keeps whole actions, up to 3 pieces, hard max per scene.
6. Stitch: colour grade, dissolves between scenes, length never over the brief (end card counts), optional logo end card.
7. Human review: note per scene → re-roll only that scene (modes: video / keyframe / video-no-keyframe) → re-stitch.

### User decisions (keep them)
- Fewer beats fully played > more beats rushed; actions at natural duration. Director decides shot lengths.
- The ad never runs longer than the brief (up to 2 s shorter is fine). Scenes, not shots, are generated.
- NO script/storyboard approval gates (making an ad must stay effortless). No music for now (picture quality first).
- Realism: food never on concrete/ground; ordinary-looking people; director must be super specific.

### NEXT STEPS (from the end-of-day review, in this order)
1. **Severity-based video re-takes** (free): re-take only on serious failures (face changes, pack turns into something else,
   big glitch); minor details (drizzle stripes, small label text) are noted on the run page, no re-take. Saves ~$1.70/run.
2. **Drop the unused per-shot video prompts in scene mode** (free): the shot breakdown still writes them; only keyframe
   prompts are used there. Saves ~$0.05–0.10/run.
3. **One real run to prove the floor plan + storyboard** (≈ $4.64): watch whether the set stays the same set across cuts
   and whether a take runs out before its last beat (takes are now screen time + 1 s).
4. **Ask the user for a clean product photo** (packed croissant, plain background; ideally also the croissant alone). The
   current upload is a busy poster with the pack tiny in a corner: the biggest remaining consistency risk.
5. **Only if vendor comparison is still the goal:** Director runs are not in Compare / Leaderboard (those cover the legacy
   pipeline only). Needs wiring up.
- Later ideas (user postponed): music bed + J/L audio cuts; final shot = slow push-in on the client's real product photo
  (different from the logo end card); Seedream 5.0 "trusted output" route for faces in Seedance.

## NEW on 2026-12-01: the Director pipeline (now the main pipeline)
- Nav: **Director pipeline** (`/director`, `/director/[id]`). The old 12-stage pipeline still works, under "Legacy pipeline" in the
  nav; a source snapshot from before the change is in `archive/legacy-pipeline-2026-12-01.zip`.
- 9 steps: 1 director's script (structured shot list: who/what/where, camera with ONE move, start/end state, cut type per
  transition, shots 4–8 s inside the video model's range) → 2 references (brief uploads = hard references, never regenerated;
  text character sheet per person) → 3 check A → 4 shot breakdown (prompts condensed for the chosen video model + continuity)
  → 5 keyframes → 6 check B → 7 video (one clip per shot; input ladder: keyframe → people refs → refs without people → text)
  → 8 stitch (dissolve/whip pan as ffmpeg crossfades, other cuts plain; crops to the brief's frame) → 9 human review (note per
  shot + timestamp, re-roll only that shot, optional keyframe redo, re-stitch).
- Check rule (user's): yes/no checklist built from the script; on a fail the script model writes the fix, ONE regeneration;
  if both fail it picks the better one and the image is flagged.
- Code: `src/lib/director/` (schemas, prompts, script + checklists, runner, service, stitch), `src/lib/providers/mock-director.ts`,
  API `src/app/api/director/`, tables `director_runs`, `director_steps` (one row per call, resumable by key), `director_notes`.
  Text adapters now accept images (vision) for checks. Director spend counts toward the monthly budget.
- Run actions: Cancel, Resume (keeps finished steps, no double pay), Re-stitch ($0), re-roll per note.
- Tests: `tests/unit/director.test.ts`. (Counts grew during the day; see START HERE for the current number.)
- First real run `c560117a…` (Sneaker, Claude → GPT Image → Seedance): completed, ≈ $3.41. Seedance accepted GPT keyframes
  without faces and refused the one with a face (and the character sheet); that shot fell back to references without people.
  So GPT-image faces into Seedance do NOT work through the API. Next option: Seedream 5.0 "trusted output" route (untested).
- Video-model comparison: run page button "Same keyframes → <other> video" (`rerunWithVideo`, API `/rerun-video`) copies
  script/references/keyframes at $0 and remakes only the breakdown and clips. Real: `51f5ee8b…` = same keyframes with
  Gemini Omni, ≈ $1.27, no refusals (Omni accepted the face keyframe).
- Fix 2026-12-01 (croissant run `9dcba165…` switched between a clear tray and an invented red "Last Bow" bag): packaging is now
  `product.packaging` (part of the product, never a prop); hero props are generated WITH the product reference; checks get the
  approved reference images (compare) and a packaging checklist item; keyframe checks use all product features.
- Editor step (8a, 2026-12-01): before every stitch the script model watches each clip (frames every 0.25 s) and picks in/out
  points (`edit:<shot>:<clip>` steps, ~$0.02 each); the script timing is only a plan. Re-roll modes: video / keyframe /
  video-no-keyframe. Audio fades (40–60 ms) at every cut.
- Length rule (user, 2026-12-01): the ad NEVER runs longer than the brief (end card included), up to 2 s shorter is fine.
  Enforced in the director prompt, normalizeScript (scales down), the editor (hard max per unit) and fitCuts at stitch.
- Scene mode (default since 2026-12-01): shots grouped by place/moment into one Omni/Seedance take each (`scenesOf`),
  scene prompt per take, video check (frames vs references, 1 re-take, keep better). (Later: keyframes for every set-up.)
- Timing (user, 2026-12-01): fewer beats fully played beat rushed ones. Shots have actionSec (natural duration); draft →
  timingIssues → one director revision (`script:revise`) → enforceTiming; final script stored under `script`.
  Editor may keep up to 3 pieces of a take. Scene takes = screen time + 1 s.
- Realism + casting (ordinary people, real skin), `performance` acting field, film grammar (screen direction, 180° rule,
  eyelines), one colour grade per ad (`grade`, ffmpeg in stitch). Checks verify acting, realism, sides of frame.
- User decided (2026-12-01): NO script/storyboard approval gates (keep it effortless); no music yet (picture first).
- December real spend: see START HERE (spend-log.md has every run).
- Pre-production pass (end of 2026-12-01, built, NOT yet tried on a real run): per-location floor plan (`layout`) + fixed
  `lighting`; per-shot `blocking` (people/product/camera in the floor plan); a checked keyframe for EVERY set-up, the
  non-opening ones sent to the scene take as storyboard references; checks verify set geography and blocking.
  Prompted by the croissant run `836d2d32…` (shelf turned into a counter, positions jumped). 95 tests passing.
- Pending idea: re-take only on serious video-check failures (face swap, pack turns into another thing, big glitch).
- END OF 2026-12-01: user stopped real spending for the day. App server is STOPPED. Start: `npm run build && npx next start -p 3100`.
- Mock mode is OFF (it was on only for the first mock check run).

---

## Earlier state (end of 2026-11-29)

Read this first in the next session. Related docs: `docs/spend-log.md` (real API spend), `docs/cost-plan.md`
(prices; its top notes override older parts), `docs/plan-brand-assets.md` (mostly built now, see below).

## Current state (end of 2026-11-29)
- **Mock mode is OFF** (user asked): `MOCK_MODE=false` in `.env.local` and `mockMode=false` in the settings table.
  Every run started from the app makes real, paid calls. State the cost before starting any run.
- **Budget: $35/month** (`MONTHLY_BUDGET_USD`). **Real spend recorded in November: ≈ $27.40** → ≈ $7.60 left.
- **Nothing is running.** Today's runs: coffee `39fa2198…` (completed, $3.00), Chocolate Croissant `5856b3e3…`
  (user-started, completed, $3.02, no end card), Sneaker launch `f1b2ee68…` (user cancelled, $0.08).
- **The app server is stopped** (stopped at the end of 2026-11-29). Start it with `npm run build && npx next start -p 3100`.
  Stopping the background task can leave the node process holding port 3100: check with `netstat -ano | findstr :3100`.
- **Nothing is committed to git.** Keep everything local; do not push; ask before committing.
- **How to run the app:** `npm run build && npx next start -p 3100` (`npm run dev` has an unresolved reload loop).
- **Tests:** `npm test` → 68 passing. `npx tsc --noEmit -p .` and `npm run lint` clean.
- **Real runs from a script** (bypassing the app): scratch scripts set `ADPIPE_FORCE_REAL=1` and import from `src/` via
  `pathToFileURL` (Windows paths need file URLs in dynamic imports). Don't start the server while a script run is
  "running": the server's boot resumes interrupted runs.

## Open items / next steps
1. **Seedance + consistent characters (proposed, not started; user to decide).** BytePlus's official "trusted outputs"
   route: Seedance accepts faces in images made by **Seedream 5.0 lite/pro/flash text-to-image** (same account, original,
   unedited, 30 days; Seedream 5.5 is NOT listed), in Seedance videos, and in their last frames. Proposed ≈ $0.65 test:
   Seedream 5.0 flash character sheet → one 4 s Seedance clip with it as reference (try base64 first; if refused, the
   original Seedream URL, since "forwarding may invalidate trust"). If it works: Seedance pipelines make character sheets
   with Seedream 5.0 instead of skipping them. Alternative: chain from a Seedance clip's last frame. Docs:
   https://ai.byteplus.com/ark/region:ap-southeast-1/docs/seedance-portrait-asset-guide . No evidence Higgsfield "bypasses"
   the face check; its "Elements"/Soul ID line up with these official routes.
2. **Bug: runs started from the app server write no rows to `api_calls`** (the call log). Step costs in `stage_nodes` are
   correct (budget uses those), so spend totals are fine. Likely cause: `recorderSet` lives on `globalThis` but
   `setCallRecorder` is per bundled copy of `providers/base.ts`, so only one route bundle gets the recorder. Script runs log fine.
3. Seedream 5.5 has never been used for a real run.
4. Optional: the coffee 6-pipeline Omni run `3bdcd8b2…` still has 6 video steps failed on Omni's daily limit (≈ $6.60 to finish).
5. Optional: auto-skip keyframes for shots with people in Seedance pipelines (Seedance refuses them anyway).

## Cost comparison (real data, 2026-11-29)
- Video is 70–80% of every ad. **Omni ≈ $0.10/s (min 3 s) ≈ $1.20 per 4-shot ad; Seedance $0.151/s (min 4 s) ≈ $2.42.**
- Images: Gemini Nano Banana 2.1 $0.034; OpenAI GPT Image 2.6 $0.10; Seedream 5.5 $0.020 + $0.008/reference (untested).
- Text, 6 steps: Gemini ≈ $0.03, OpenAI ≈ $0.04, Claude ≈ $0.24.
- Cheapest full ad: Gemini text → Gemini images → Omni ≈ $1.70. Claude → Gemini → Seedance ≈ $3.00 (real).

## Vendors and models (`src/config/models.ts`)
| Vendor | Text | Image | Video | Notes |
|---|---|---|---|---|
| OpenAI | gpt-6.2-sol | gpt-image-2.6-sunburst ($0.10) | – | Image references go through `images.edit` |
| Claude | claude-opus-5-5 | – | – | Structured output via `output_config.format`, trimmed schema |
| Gemini | gemini-3.1-pro-preview | gemini-nano-banana-2.1 ($0.034) | gemini-omni-1.2-flash (~$0.10/s, 3–15 s clips) | SDK `apiVersion: "v1beta"`; video via **Interactions API**; Tier 1 limit **40 video requests/day** |
| ByteDance (BytePlus ModelArk) | – | Seedream 5.5 `dola-seedream-5-5-261028` ($0.020 + $0.008/reference) | Seedance 2.5 Flash `dreamina-seedance-2-5-flash-261115` (~$0.151/s, 4–30 s clips) | Key set; Seedance verified for real 2026-11-29 (refuses realistic faces in input images); Seedream untested. Account also has Seedream 5.0 flash/pro, Seedance 2.5 / 2.0 / 2.0-fast / 2.0-mini activated |

## Pipeline (12 stages)
script → cast (1–3 people) → character sheets (one per person) → product image → scene (with a list of
locations and their shots) → actions (who is in each shot) → lighting → camera → location masters (one per
location) → shot settings (one per shot, from its camera angle, using its location master) → keyframes
(references: shot setting + people in shot + product) → video (first frame = keyframe; Omni also gets the
people + product as references; Seedance can't mix, so first frame only).

Run modes: Creative / Directed / Both (brief has optional per-field Creative direction).
Prompt versions in the DB: style v3 ("realistic, professionally filmed TV commercial"), **script v3** (ad structure +
tagline), keyframes v3, **video v4** (sound effects only), character v2 (cast), actions v2 (cast per shot), scene v2 (locations).
Seedance pipelines skip the character-sheet stage (see below).

## Built on 2026-11-28 (all in mock mode tests; real runs noted)
- Directed mode + creative direction fields; full cast; image-referenced video; realism prompts (real runs).
- Product image, location masters, shot settings; keyframes built from references (real run: coffee, images only).
- Run page: **cost per pipeline × step** table (shared steps split, reused shown as $0) and **live image
  previews** (thumbnails on step cards, gallery in the step drawer).
- ByteDance vendor (adapter `src/lib/providers/bytedance.ts`, tests `tests/unit/bytedance.test.ts` with a fake server).
- Fixes: Omni via Interactions API; video cost billed on real clip length; per-model minimum clip length
  in estimates; 30–150 s back-off on video rate limits; sound toggle in Compare; final video row first in Compare.

## Built on 2026-11-29: "Your images" on the brief
- Brief form → **Your images (optional)**: upload product photos (max 4), character photos (3, cast order),
  location photos (3, location order), camera-angle photos (6, shot order). Stored in `data/media`, listed in `briefs.assets`.
- Per group checkbox **Use as reference**: off = the upload *replaces* that image (no vendor call, $0, artifact meta
  `provided: true`); on = each image model still generates, with the upload as the first reference and a
  "reproduce this faithfully" line added to the prompt (artifact meta `uploadReferences`).
- Matching is by position; items without a photo are generated as before. Keyframes/video use the result either way.
- Compare: "Your image" / "From your photo" badges; no A/B vote when both sides show the same upload.
- Node keys include the uploads only for the image stage they belong to, so text nodes still get reused.
- Code: `src/lib/pipeline/assets.ts`, `src/app/api/uploads/route.ts`, `src/components/asset-uploads.tsx`, runner image branch. Tests: `tests/unit/assets.test.ts`.
- Not handled: the Cast stage still writes its own text description, which can disagree with a replaced character photo.

## Built on 2026-11-29: logo end card, sound-effects audio, ad-structured script
- Brief form → **Logo end card** checkbox, logo upload, end line (empty = script's `tagline`), background colour.
  `src/lib/endcard.ts` appends a 2.5 s card to the final video with ffmpeg (real logo, $0, same in every pipeline).
  If ffmpeg/logo fails the run still finishes; video node output says `endCard: "skipped: …"` (shown in Compare).
  A damaged logo is checked first (looped broken images make ffmpeg hang forever).
- Script prompt v3 (auto-upgrade from v2 on boot): hook → product as hero (label to camera) → benefit → hero
  product shot; no dialogue; new `tagline` field in the script schema.
- Video prompt v4 (auto-upgrade from v3): sound effects only, punching up the shot's action; no speech/voiceover.
- Not done: the voiceover text is still never used (by choice: SFX only for now).

## 2026-11-29 evening: first real Seedance run, input-image refusals
- Run `39fa2198…` (Coffee, Claude → Gemini → Seedance, script v3 / video v4, text-only end card): finished, ≈ $3.00.
- **Seedance refuses any input image that looks like a real person, AI-generated ones included**
  (`InputImageSensitiveContentDetected.PrivacyInformation`). Hands/objects pass; a visible face does not; the character sheet is refused too.
- Runner now tries, per clip: keyframe → character + product sheets as references → product sheet → text only
  (`videoInputAttempts`); clip meta records `inputs` and `refusedInputs`. Refusals cost $0.
- Runner now books the cost of items that finished when a node fails, waits for in-flight items before failing,
  and a retried node keeps its finished clips/images instead of remaking them.
- **Rule (user's decision): a pipeline with Seedance video always skips Character sheets** (`SKIPPED_FOR_VIDEO_VENDOR` /
  `effectiveSpec` in `src/config/capabilities.ts`, applied in the planner). The Cast text still goes into the video prompt.
  Pipeline page shows "skipped for ByteDance". Side effect: in a mixed Omni/Seedance matrix their keyframes are no longer shared.
- Seedance activation can take a few minutes to reach the API after the console shows "Activated".
- Seedance clips are ≥ 4 s, so a 12 s brief with 4 shots gives 16 s + 2.5 s end card.

## Known issues / watch-outs
- Product sheet vs keyframes: bag design still drifts a little → upload a product photo on the brief ("Your images").
- Uploaded/replaced images are still redrawn by the keyframe model; only the end-card logo is pixel-exact.
- Seedance's 4 s minimum makes ads longer than the brief (12 s brief → 16 s + 2.5 s end card).
- Sound: video v4 asks for SFX only, but nobody has listened to the real ads yet to confirm there is no speech.
- Omni Tier 1: 40 clips/day; a 6-pipeline matrix is ~24 clips.
- Gemini AI Studio billing page: the active account is "My Billing Account 1" (the default view shows a closed account).
- An unexplained ~THB 300 card charge from Google: not on the Gemini billing account; user to check payments.google.com.
