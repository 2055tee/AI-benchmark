# AdPipe Bench: real API spend log

All amounts in USD. "Recorded" is what the app stored for each step (`stage_nodes.cost_usd`, using the
prices in `src/config/models.ts`). Vendor invoices are the source of truth; check them before relying
on these numbers. Video is priced at $0.10 per second of 720p (Omni 1.1 list price; Omni 1.2 may be
about $0.07/s, which would make the video lines about 30% lower).

## 2026-11-28

### Runs in the app

| Run (id) | Status | OpenAI text | OpenAI images | Claude text | Gemini text | Gemini images | Gemini video | Total |
|---|---|---|---|---|---|---|---|---|
| Creative test · 3 text × 2 image · Omni video (`f3a399fc`) | done, 3 ads | 0.04 | 1.50 | 0.19 | 0.02 | 0.51 | **3.60**¹ | **5.86** |
| Creative test · full cast + image-referenced video (`3c294242`) | done, 6 ads | 0.03 | 1.70 | 0.19 | 0.02 | 0.58 | 7.20 | **9.73** |
| Realism test · keyframes only, no video (`090327dd`) | done | – | 0.50 | – | 0.02 | 0.17 | – | **0.69** |
| Final test · Ember & Oak coffee · realistic pro commercial (`71e76df0`) | done, 1 ad | – | – | – | 0.03 | 0.17 | 1.20 | **1.39** |
| Coffee · 6 pipelines · product + locations + shot settings (`3bdcd8b2`) | videos blocked by Omni's daily limit | 0.05 | 3.40 | 0.24 | 0.02 | 1.12 | **0.60**² | **5.43** |
| **Runs subtotal** | | **0.12** | **7.10** | **0.62** | **0.11** | **2.55** | **12.60** | **23.10** |

¹ The app recorded $2.40: it priced the clips at the requested 2 s instead of the 3 s Omni actually made (bug fixed the same day). 12 clips × 3 s = 36 s.
² 2 clips (6 s) were made before the daily limit hit; the app shows $0 until the video step completes, but they are billed.

### Checks and tests outside the app (estimated)

| What | Vendor | About |
|---|---|---|
| Smoke tests (one short text call per vendor, several times) | all | 0.01 |
| Real-API check of all six text stages × 3 vendors, plus 2 test images | OpenAI / Claude / Gemini | 0.50 |
| Gemini model probes and image debugging (≈ 7 images) | Gemini | 0.25 |
| Cast/actions format checks on a database copy | Claude / Gemini | 0.15 |
| 2 Omni test clips (3 s each: text-only, then keyframe + character reference) | Gemini | 0.60 |
| **Subtotal** | | **≈ 1.50** |

### Totals by vendor

| Vendor | Spent (about) | Balance seen 2026-11-28 | Notes |
|---|---|---|---|
| OpenAI | **≈ 7.40** | $6.12 (checked before the last run, which used about $3.45 more) | Images are most of it ($0.10 each). |
| Anthropic (Claude) | **≈ 0.90** | $4.39 | Text only. |
| Gemini | **≈ 16.10** | THB 448.97 shown; today's usage not posted yet | Video ≈ 13.20 of it (132 s of clips). |
| **All** | **≈ 24.40** | | |

### Video generated
- 44 Omni clips, ≈ 133 s in total (42 in the app, 2 test clips); 10 finished ads (121 s).
- Omni Tier 1 limit: **40 video requests per day** (one request per clip). Today's runs hit it.

### App budget
- Monthly cap raised from $20 to $35 (`MONTHLY_BUDGET_USD` in `.env.local`) before the last run.

### Still to pay for
- Finishing the coffee 6-pipeline run: 22 more clips ≈ 66 s ≈ **$6.60** of Gemini video, once the daily limit resets.

### 2026-11-29: coffee ad, Claude → Gemini → Seedance (run `39fa2198…`)
- Claude text ≈ $0.24, Gemini images ≈ $0.34 (product sheet reused, $0). **≈ $0.58 total.**
- Seedance video **failed before any charge**: `ModelNotOpen` — `dreamina-seedance-2-5-flash-261115` must be activated in the Ark Console. Retry the video node only (≈ $2.40) after activating.
- Video finished later the same evening: Seedance ≈ **$2.42** (4 clips × 4 s; 2 of them billed in an attempt that was refused on shot s3).
  Seedance refuses photoreal people in input images (`InputImageSensitiveContentDetected.PrivacyInformation`), AI-generated
  faces included. Shot s3 (face) fell back to text + product sheet; the character sheet was refused too. **Run total ≈ $3.00.**

### 2026-11-29 late: user-started runs from the app (mock mode off)
- Chocolate Croissant `5856b3e3…`: Claude → Gemini → Seedance, completed, **≈ $3.02** (Seedance refused the keyframes of s1 and s3).
- Sneaker launch `f1b2ee68…`: cancelled by the user, **≈ $0.08**.
- These two runs have no rows in `api_calls` (server call-log bug, see HANDOFF); their step costs are correct.
- **November total recorded in the app: ≈ $27.40 of the $35 cap.**

## December 2026

### 2026-12-01: first Director-pipeline run, Claude → GPT Image → Seedance (run `c560117a…`)
- Brief: Sneaker launch, 12 s, realistic. Estimate $3.20, **actual ≈ $3.41** (cap $5).
- Claude ≈ $0.73 (script, sheet, breakdown, 10 checks, 1 pick); GPT Image ≈ $1.00 (4 references + 6 keyframes: all 3 keyframes failed check B once); Seedance ≈ $1.82 (3 × 4 s).
- GPT-Image → Seedance test: keyframes **without a face** (feet/shoe close-ups, s1 and s3) were accepted as first frames.
  The keyframe **with a visible face** (s2) was refused as first frame AND the character sheet as reference
  (`InputImageSensitiveContentDetected.PrivacyInformation`); s2 fell back to product + location references with the text
  character sheet, and Seedance drew the runner from the waist down. Refusals cost $0.
- A free re-stitch (v2) fixed black side bars (GPT Image is 3:2; stitching now crops instead of padding).

### 2026-12-01: same keyframes, Gemini Omni video (run `51f5ee8b…`, re-run of `c560117a…`)
- Script, references, keyframes and checks copied from `c560117a…` at $0 (new "Same keyframes → other video model" action).
- Claude shot breakdown for Omni ≈ $0.07; Omni 3 × 4 s = $1.20. **Run total ≈ $1.27.**
- Omni took every keyframe as first frame, including s2 with Maya’s face (Seedance refused it). Her look matches the reference.
- **December total: ≈ $4.68 of $35.**

### 2026-12-01: quick-cut Director run, Claude → GPT Image → Omni (run `43011abc…`)
- First run where the director picks on-screen length: 6 shots, 1.2/1.5/1.0/1.6/2.5/4.2 s on screen from 3–6 s clips.
- Estimate $3.71, **actual ≈ $4.94**: 25 s of video generated (≈ $2.50) vs 18 s assumed; more keyframe regenerations.
  Fix: director told to use the shortest clip that fits; estimate now assumes +1 s per clip.
- No refusals. **December total: ≈ $9.62 of $35.**

### 2026-12-01: croissant run `9dcba165…`, video-only re-roll of s2 and s4 (new mode "video-no-keyframe")
- The keyframes of s2/s4 showed an invented red "Last Bow" bag; the clips were re-made from references only (product photo,
  people, location) with a packaging note: Omni 3 s + 4 s = **$0.70**. Both now show the clear tray with the red Bow band.
- Side effect: without the keyframe, blocking drifted (s4: Mint and Tan swapped sides). **December total: ≈ $10.32 of $35.**

### 2026-12-01: croissant `9dcba165…` re-edited by the new editor step (Claude watches each clip)
- 7 edit calls ≈ **$0.12**, no new video; stitch v4 (15.1 s). Editor extended s3 to include the grab, cut s4/s6/s7 before glitches.
- **December total: ≈ $10.44 of $35.**

### 2026-12-01: croissant re-run in SCENE mode, same keyframes, Omni (run `540240d5…`)
- 2 scene takes (11 s + 12 s), both failed the video check and were re-taken once; neither re-take passed, first takes kept.
- Video $4.60 (46 s generated), video checks $0.39, scene prompts $0.05, edits $0.07. **Run total ≈ $5.10.**
- Ad came out 21.4 s for a 15 s brief (editor kept almost whole takes). **December total: ≈ $15.54 of $35.**

- Re-cut with the hard length limit (editor re-watched 2 takes, ≈ $0.07): stitch v2 = 14.5 s. **December total: ≈ $15.61 of $35.**

### 2026-12-01: fresh croissant run `836d2d32…` (scenes, realism, real-time beats), Claude → GPT Image → Omni
- Stopped twice for empty credit (Anthropic, then Gemini prepay); resumed after top-ups, no double pay.
- Script $0.17, refs $0.60, checks $0.38, sheets $0.07, breakdown+scene prompts $0.21, keyframes $0.30, video $3.40
  (all 4 takes failed the video check, so both scenes were re-taken: ~$1.70 of re-takes), video checks $0.43, edits $0.06.
- **Run total ≈ $5.62** (estimate $4.34). Ad 13.9 s for a 15 s brief.
- **December total (app): ≈ $26.92 of $35.**
