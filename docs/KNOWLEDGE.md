# AdPipe Bench: knowledge base (MVP wrap-up, 2026-12-12)

Read this first when you come back. It covers what the project is, how to start it, what we built and in what
order, what works, what doesn't, and the lessons about what gives better ads and why. The other files in `docs/`
are working notes from individual days. They have more detail but are partly out of date (see "Other docs" at the end).

---

## 1. What this is, in one paragraph

A local Next.js app that makes short video ads from a written brief with AI, and lets a human judge the results.
It started as a **benchmark** that compared OpenAI, Claude and Gemini stage by stage (the "Legacy pipeline", with blind
A/B voting and a leaderboard). From 2026-12-01 the main work became the **Director pipeline**: one AI "director"
(Claude) plans the ad like a film shoot, image models make references and a storyboard, a video model (Gemini Omni
or ByteDance Seedance) films each scene, and code edits and stitches the final ad. A human reviews it and re-rolls
single scenes. A small **video editor** (ffmpeg only, $0) lets you re-cut the result by hand.

## 2. Starting it again

- **Mock mode is ON** (set at wrap-up): every vendor returns fake output, so nothing costs money. Two switches control it,
  and **both** must say the same thing:
  - `.env.local` → `MOCK_MODE=true`
  - the `settings` table in `data/app.db` (`mockMode`), which wins over the env file. Change it on the **Settings** page
    (toggle "Mock mode").
- To go real again: keys in `.env.local` (OpenAI, Anthropic, Gemini, `ARK_API_KEY` for ByteDance), `MOCK_MODE=false`,
  turn the Settings toggle off, restart. A vendor with an empty key always stays mocked. Run `npm run smoke` (one tiny
  text call per vendor) before any paid run. Model IDs and prices live only in `src/config/models.ts`.
- Run: `npm install`, then `npm run dev` → http://localhost:3000 → **Director pipeline** in the nav.
  (In late November `npm run dev` had a reload loop; if it comes back use `npm run build && npx next start -p 3100`.)
- Checks: `npm test` (167 unit tests, ~70 s), `npx tsc --noEmit`, `npm run lint`. All passed at wrap-up.
- ffmpeg must be on the PATH for stitching, the end card and the video editor.
- Stack: Next.js 16.4, React 19, TypeScript strict, Tailwind, SQLite (Drizzle + better-sqlite3), Zod, the official
  `openai`, `@anthropic-ai/sdk` and `@google/genai` SDKs, Vitest, Playwright. Read `node_modules/next/dist/docs/` before
  changing Next.js code (see `AGENTS.md`).

### Where the run data is (NOT in git)
- `data/app.db` (SQLite: briefs, runs, steps, notes, editor projects) and `data/media/` (every image and video, ~1.1 GB,
  574 files). `data/` is git-ignored because it is too big for GitHub. **It exists only on this PC (OneDrive folder)**.
  Back it up if you want to keep the runs; a fresh clone starts with an empty database.
- `image.png` in the repo root is the Coke bottle photo used in the Coke briefs.

## 3. Repo map

| Path | What it is |
|---|---|
| `src/lib/director/` | **The Director pipeline.** `prompts.ts` (all director/check prompt text, `HARD_FOR_VIDEO`), `script.ts` (script normalising, timing, checklists, scenes, spots), `schemas.ts` (Zod), `assemble.ts` (the 7-part video prompt, written by code), `runner.ts` (all steps, re-rolls, Fix scene, resume), `service.ts` (create runs, estimates, notes), `stitch.ts` (ffmpeg stitch, grade, dissolves, packshot), `scenefix.ts` (Fix scene logic), `types.ts` |
| `src/lib/editor/` | Video editor: timeline model, render with ffmpeg, project storage |
| `src/lib/providers/` | One adapter per vendor (`openai.ts`, `anthropic.ts`, `gemini.ts`, `bytedance.ts`), `base.ts` (mock routing, retries, Zod repair retry, cost, call log), `mock.ts` + `mock-director.ts` (fake output) |
| `src/lib/pipeline/` | The Legacy 12-stage benchmark pipeline (planner, runner, budget, compiler) |
| `src/lib/grid.ts`, `endcard.ts`, `media.ts` | Product-sheet grid split, logo end card, media files |
| `src/config/` | `models.ts` (every model ID and price), `capabilities.ts` (who can run which legacy stage), `env.ts` |
| `src/app/director/`, `src/app/editor/` | Director pages (`/director`, `/director/[id]`) and editor pages |
| `src/components/` | `scene-editor.tsx` (notes on a scene: scrub, red box, reference image), `scene-script.tsx` (edit a scene's steps), `scene-fix.tsx` (Fix scene multiple choice), `video-editor.tsx`, `director-parts.tsx` |
| `tests/unit/` | Vitest. `director.test.ts` is the big one; `scenefix.test.ts` covers Fix scene |
| `scripts/` | `seed.ts` (demo data), `smoke.ts` (real connection test), `screenshots.ts` |
| `archive/legacy-pipeline-2026-12-01.zip` | Source snapshot of the legacy pipeline before the Director work |
| `higgsfield_skill/` | Two Higgsfield prompt-writing skills kept for reference (acting director, Seedance prompt writer) |
| `adpipe-bench-prompt.md` | The original build prompt for the benchmark app (2026-11-26) |

## 4. What we did, in order

| Date | What happened |
|---|---|
| 2026-11-26 | App built from `adpipe-bench-prompt.md`: the benchmark (12 stages, any vendor per stage, blind A/B voting, Elo leaderboard, mock mode). |
| 2026-11-28 | First real API calls. Found that the **Sora API is shut down** (OpenAI has no video) and **Veo is shut down on the Gemini API**; switched to **Gemini Omni Flash**. First real ads. 44 Omni clips; hit Omni's 40 videos/day limit. |
| 2026-11-29 | Added ByteDance (Seedream images, Seedance video). **Seedance refuses any input image with a face**, AI-made faces included. Added "Your images" uploads on the brief and a logo end card. November spend ≈ $27.40. |
| 2026-12-01 | **Director pipeline** built and made the main pipeline (legacy kept under "Legacy"). Scene mode (one take per scene), editor step (Claude watches each take and picks cuts), the hard length rule, realism and casting rules. 7 real runs (sneaker, croissant). |
| 2026-12-05 | Investigated where the plan gets lost before the video model (`docs/pipeline-investigation.md`). Fixed the director call hitting Claude's grammar limit (split into plan + shots). Video prompt assembled in code with timed storyboard beats. Runs `9743085b`, `cf5eefc5`. |
| 2026-12-06 | Fixes 1-6 (up to 3 product photos as references, closing packshot from the client photo, timing margin…). **Storyboard sheet** replaced per-shot keyframes; **keyframes became a guide only**, never the forced first frame. Scene review (notes per scene, re-roll). **Video editor** tab. SonicFlow headphones run. Spend cap removed from every pipeline (tracking and estimates kept). |
| 2026-12-07/08 | Three 30 s Coca-Cola runs. Added timed `actionSteps`, a stop when the story can't fit the ad, high-effort planning, no cast cap, location "spots", max 2 shots per take. **MUST FIX**: the ~5,000-word video prompt was cut to a 7-part prompt of ~300-500 words (`docs/must-fix-video-prompt.md`). Re-roll per scene with all its notes; scene script panel. |
| 2026-12-09 | Committed as `0849a65`. |
| 2026-12-11 | Re-rolled sc2/sc3/sc4 of Coke `e48a5e2c` with the 7 notes ($3.71). Built **Fix scene** (multiple-choice script fixes). |
| 2026-12-12 | MVP wrap-up: this doc, mock mode on, everything committed and pushed. |

## 5. The Director pipeline as it stands

Brief → **1 Script** → **2 References** → **3 Checks** → **4 Storyboard** → **5 Video** → **6 Video check** →
**7 Edit** → **8 Stitch** → **9 Human review**.

1. **Script (Claude, high effort).** Two calls (plan, then shots) because one call broke Claude's grammar limit. Story arc,
   characters, locations with spots, product, shots with `actionSteps` ("sec | what"), camera, cut types, an `avoid` list
   taken from the brief's never-rules. Code fixes the timing: `actionSec` = the larger of the director's number and the
   sum of the steps. If the story needs more time than the ad has (+1 s), the run **stops after the script**, before
   anything paid. You can Resume (it squeezes) or shorten the brief.
2. **References.** Client uploads are used as they are (hard references, never redrawn). Everything else is generated:
   one image per character, the product views, each location wide plus a close view of each spot used.
3. **Checks.** Claude checks every image against a yes/no list (one fact per item). On a fail: one regeneration, then it
   picks the better of the two.
4. **Storyboard.** One grey sketch sheet with up to 9 numbered panels for the whole ad (one image call), cut into
   panels by code. Each take gets its panels plus the one before and after, as a **loose guide only**.
5. **Video.** One continuous take per scene (a scene is one place/moment, at most 2 shots, never moving between spots).
   The prompt is written by code (`assemble.ts`) in 7 parts: Overall, References, Style, Camera, Breakdown
   (`x-y s · shot · beat`), Audio, Avoid. References: people first (Omni takes at most 8 images).
6. **Video check.** Claude looks at frames of the take: right people, every beat on time, the product, the set staying
   put, no glitches, the avoid list, real-time speed. A failed take is **kept and flagged**. There's no automatic re-take
   (`retryVideo` is off by default).
7. **Edit.** Claude watches each take (frames every 0.25 s) and picks in/out points (up to 3 pieces per take).
8. **Stitch (ffmpeg).** Colour grade, dissolves, crop to the ad's frame, optional closing packshot from the client's
   product photo (only if it is ≥ 1000 px wide), optional logo end card. **Never longer than the brief.**
9. **Human review (you).** Notes per scene with a time, a red box and an optional reference image. One re-roll per scene
   uses all its open notes. **Scene script** lets you rewrite a scene's steps. **Fix scene** (~$0.05) reads the script,
   notes and failed checks, and offers a/b/c fixes for contradictions and for actions the video model can't do. Nothing
   is saved until you pick. Then re-stitch ($0) or open the run in the **video editor**.

Other run actions: Cancel, Resume (finished steps are never paid twice), Re-stitch, "Same keyframes → other video model".

## 6. What works

- **The whole flow, end to end**, in mock mode and on real runs: 14 completed real Director runs.
- **Claude as director and checker.** It writes usable shot plans and its checks catch real faults (faces drifting, objects
  vanishing, a door closing mid-take, on-screen camera text). Checks were refocused on the 7 core points so they stop
  failing takes on trivia.
- **Gemini Omni Flash** as the video model: accepts faces, keeps faces and clothes from the references, keeps label
  text, plays real-time speed, keeps beat timestamps within ~0.5 s (measured on Coke), native ambient sound/SFX.
- **Client uploads as hard references** (product photo, logo). The logo end card is pixel-exact.
- **Cost control**: Resume without double pay, estimates before every run, spend recorded per step. App spend matched the
  Claude and OpenAI dashboards within a few percent.
- **The hard length limit** (an ad slot is a fixed length) is enforced in code at every step.
- **The video editor**: take swap, trim, split, reorder, speed, transitions, text, end card, music with ducking, $0.
- **Mock mode** for building and testing without spend; 167 unit tests.

## 7. What doesn't work (yet)

- **No real run came out clean.** On every complex scene, at least one take failed its check. Typical Omni failures:
  - fine hand work: two bottles in one hand, pushing a door with the back of a hand that holds a bottle, twisting a cap;
  - object permanence: a bottle vanishes, appears through a closed door, two clinking bottles merge;
  - identity: the wrong person's hand holds the bottle, a person is duplicated or sits in someone else's seat;
  - the set changes inside one take (fridge → table), objects change shape (bottles turn long-neck);
  - stray on-screen UI ("100MP", "3800 K" camera overlay).
  Many of these come from the **storyboard asking for actions that are hard for any video model**, not from a code bug.
- **Automatic video re-takes didn't help**: on the croissant runs every re-take failed again (~$1.70 wasted per run), so
  they were turned off. A human picks what to re-roll.
- **Seedance refuses faces** in input images (first frame or reference), even AI-made ones. It's only usable for shots
  without faces. The official "trusted output" route (Seedream 5.0 faces) was never tested.
- **Estimates run low**: actual cost was 1.2-2.2x the estimate (regenerations, longer takes, high-effort planning).
- **Long takes** (13-15 s, many beats) lose the late beats. Short takes with few actions play better.
- **Not tried on a real run yet**: Fix scene, the 7-part prompt A/B test (old vs new prompt on one scene, ~$1.50), the
  fridge close-up reference fix (~$0.25), music, voice-over.
- Director runs are **not** in Compare/Leaderboard (those only cover the legacy pipeline).
- Small known issues: the test "all open notes of one scene go into one re-roll" fails now and then (also on older
  code); runs started from the server once wrote no rows to `api_calls` (step costs were fine); the Google billing page
  never matched the app's Gemini figure (it lags hours; left open).

## 8. What gives better results, and why

| Do this | Why (what we saw) |
|---|---|
| **One continuous take per scene**, not one clip per shot | Separate clips jump: the set, positions and faces change between cuts. One take keeps them. |
| **At most 2 shots per take, never move between spots in a take** | A take that walked fridge → table morphed the location (Coke run `74671375`). |
| **Keep the video prompt short (~300-500 words, 7 parts)** | At ~5,000 words Omni kept the gist but dropped details and late beats. Prompt guides for Omni describe a short director's brief. (Not yet proven with the A/B test.) |
| **Storyboard as a sketch, used only as a guide** | Forcing a keyframe as the first frame made the ads look AI-made and made cuts jump. A grey sketch gives staging without imposing a look, and it's one image call instead of many. |
| **Few, simple actions at their natural speed** | "Fewer beats fully played > more beats rushed." The director under-reported action time (5.5 s written for ~12 s of action), so Omni skipped beats. Timed `actionSteps` fixed the planning side. |
| **One object per hand, one simple action at a time, nothing appears from nowhere** | These are the actions video models fail on (`HARD_FOR_VIDEO` in `prompts.ts`). Write the storyboard around them; Fix scene offers simpler versions. |
| **Put realism rules in the brief explicitly** | The director wrote "held by the neck" because the brief never said "never by the neck". It follows the brief literally. |
| **Every person on screen gets a reference image, people first** | With a cast cap of 3, the friends had no reference and drifted. Omni keeps faces from references very well. |
| **Upload a clean product photo (plain background, ≥ 1000 px)** | A busy poster with a tiny pack caused packaging drift (an invented red bag). A large photo also enables the closing packshot. |
| **Reference images that agree with each other** | sc2's fridge references disagreed on the door hinge, and the take followed neither. |
| **Claude → GPT Image → Omni** | The combination used for almost every run. GPT Image follows references well; Omni takes faces; Claude plans and checks reliably. Nano Banana images are 3x cheaper ($0.034 vs $0.10) but were used less. |
| **No automatic video re-takes; human notes + one re-roll per scene** | Auto re-takes rarely passed. Human notes are specific and the re-roll fixed most noted points (Coke: caps, who opens the bottle, the opener). |
| **Planning calls at high effort** | Better timing and fewer impossible shots. Costs more (~$2 of planning on a 30 s ad). |

## 9. Vendors, models and real costs

| Use | Model (in `models.ts`) | Real cost seen |
|---|---|---|
| Director, checks, edit | Claude `claude-opus-5-5` | ~$0.25 (12 s ad) to ~$2.10 (30 s at high effort) per run |
| Images | OpenAI `gpt-image-2.6-sunburst` | $0.10 per image |
| Images (cheaper) | Gemini `gemini-nano-banana-2.1` | $0.034 per image |
| Images (untested) | ByteDance Seedream 5.5 | $0.020 + $0.008 per reference |
| Video | Gemini `gemini-omni-1.2-flash` | ~$0.09-0.10 per second, clips 3-15 s, 40 videos/day on Tier 1 |
| Video | ByteDance Seedance 2.5 Flash | ~$0.151 per second, clips 4-30 s, refuses faces |
| Text (legacy) | OpenAI `gpt-6.2-sol`, Gemini `gemini-3.1-pro-preview` | a few cents per run |

- **Video is 60-80% of every ad's cost.** A 30 s Coke ad was ~$7-11 all in; a 12-15 s ad ~$3-6.
- Technical gotchas: Omni must go through the Gemini **Interactions API** (`generateVideos` is Vertex-only); Gemini SDK needs
  `apiVersion: "v1beta"`; Claude rejects forced `tool_choice`, so structured output uses `output_config.format` with a
  trimmed schema; Claude structured calls need `max_tokens` 64000 or long scripts get cut off (and are still billed).
- **Spend recorded**: November (legacy runs + tests) ≈ $27.40. December Director runs $90.15 (app figures, re-rolls
  included). Vendor invoices are the source of truth.

## 10. Run archive (kept in `data/`, all Claude script → GPT Image → video model)

| Run | Date | Brief (length) | Video | Spend (est.) | Notes |
|---|---|---|---|---|---|
| `9b858103` | 12-01 | Sneaker (12 s) | Seedance | $3.40 (3.20) | |
| `c560117a` | 12-01 | Sneaker (12 s) | Seedance | $3.41 (3.20) | First Director run; face keyframe refused, runner drawn waist-down |
| `51f5ee8b` | 12-01 | Sneaker (12 s) | Omni | $1.27 (1.30) | Same keyframes as `c560117a`; Omni took the face |
| `43011abc` | 12-01 | Sneaker, quick cuts (12 s) | Omni | $4.94 (3.71) | 6 shots, director picks screen time |
| `9dcba165` | 12-01 | Croissant (15 s) | Omni | $6.51 (5.24) | Invented red bag → packaging became part of the product |
| `540240d5` | 12-01 | Croissant, scenes (15 s) | Omni | $5.17 (2.70) | First scene mode; all re-takes failed too |
| `836d2d32` | 12-01 | Croissant, realism (15 s) | Omni | $5.62 (4.34) | Best of 12-01: story plays fully; set and positions jump between cuts |
| `3df0e9d7` | 12-05 | Croissant | Omni | $0 | Failed (director call too large); fixed |
| `9743085b` | 12-05 | Croissant v2 (15 s) | Omni | $7.79 (4.64) | Assembled prompt + storyboard beats |
| `cf5eefc5` | 12-05 | Coffee, Ember & Oak (12 s) | Omni | $6.40 (3.97) | |
| `af37d005` | 12-06 | Sneaker (12 s) | Seedance | $6.29 (4.62) | |
| `2cc2f297` | 12-06 | SonicFlow headphones (17.5 s) | Omni | $8.89 (4.35) | Product views right; face drift sc1; re-rolled by hand; editor test project |
| `07f5a5f1` | 12-07 | Coke, Share the Cold (30 s) | Omni | $11.31 (6.84) | Felt short: director under-reported action time |
| `74671375` | 12-08 | Coke v2 (30 s) | Omni | $8.07 (5.57) | Timed actions; location morph inside a take; "held by the neck" |
| `e48a5e2c` | 12-08 | Coke v3 (30 s) | Omni | $11.08 (7.04) | Latest. 7 notes, sc2-sc4 re-rolled 12-11; final = stitch v4. sc2/sc3 still fail (hard actions) |

Open a run at `/director/<id>`. Final videos are in `data/media/` (the path is in `director_runs.final_path`).

## 11. If you pick it up again: suggested next steps

1. Try **Fix scene** on sc3 of `e48a5e2c` (~$0.05), pick the simpler action, re-roll (~$1). This tests whether simpler
   storyboards fix the remaining failures.
2. Run the **A/B test** of the old long prompt vs the 7-part prompt on one scene (~$1.50), to confirm the biggest change.
3. A **"Check my storyboard"** button on the brief: flag hard actions before any money is spent (idea, parked).
4. Better estimates (use real averages: ~1.5x the current figure).
5. Later: music bed, voice-over, Seedream 5.0 trusted faces for Seedance, Director runs in Compare/Leaderboard.

## 12. Other docs (history; this file wins where they disagree)

| File | What it holds |
|---|---|
| `docs/HANDOFF.md` | Day notes up to 2026-12-01 (legacy pipeline, first Director runs, vendor table) |
| `docs/spend-log.md` | Every real spend up to 2026-12-01, per vendor |
| `docs/cost-plan.md` | Early price plan (partly superseded) |
| `docs/plan-brand-assets.md` | Plan for uploads and end card (built) |
| `docs/director-pipeline-fixes.md`, `docs/claude-code-implementation-prompt.md` | The 2026-12-05 fix plan and its task prompt |
| `docs/pipeline-investigation.md` | Where the director's plan got lost before the video model (2026-12-05) |
| `docs/director-call-too-large.md` | Claude's grammar-limit failure and the plan/shots split |
| `docs/must-fix-video-prompt.md` | The 7-part video prompt spec and why |
