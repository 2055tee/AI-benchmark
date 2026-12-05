# PROJECT: AdPipe Bench — a benchmark website for AI advertisement-creation pipelines

You are building a complete, working web app in this workspace, then testing and rewriting it yourself until it is polished and passes every check below. Do not stop to ask questions. Make sensible decisions, record them in README.md, and keep going until the "Definition of Done" (section 12) is fully met.

The app benchmarks OpenAI vs Claude (Anthropic) vs Gemini (Google) across every stage of an AI ad-creation pipeline, and assembles full end-to-end pipelines where each stage can use a different vendor's model, then compares the results side by side. **Humans are the only judges.**

---

## 1. Tech stack (fixed)
- Next.js 15 (App Router) + TypeScript (strict) + Tailwind + shadcn/ui
- SQLite via Drizzle ORM + better-sqlite3 (single local file `data/app.db`)
- Generated media saved to `data/media/`, served through a route handler
- Zod for all schemas
- Official SDKs: `openai`, `@anthropic-ai/sdk`, `@google/genai`
- Server-Sent Events for live run progress
- In-process job runner with p-limit concurrency and per-vendor rate limiting
- Vitest for unit/integration tests, Playwright for end-to-end and screenshot checks
- Recharts for charts

## 2. Secrets, env files and config
- Create these files yourself at the project root:
  - `.env.example` — documented template with every variable and a comment on where to get each key.
  - `.env.local` — copy of the template with EMPTY values, ready for the user to fill in:
    ```
    OPENAI_API_KEY=
    ANTHROPIC_API_KEY=
    GEMINI_API_KEY=
    MOCK_MODE=true
    MONTHLY_BUDGET_USD=20
    ```
  - Make sure `.gitignore` excludes `.env.local`, `data/`, and `node_modules`.
- NEVER invent, guess, or hardcode API keys. NEVER ask for or print real keys. Keys are read only server-side from `.env.local`.
- Settings page: shows each key's status (present/missing — never the value), a "Test connection" button per vendor (cheapest possible call), budget cap, concurrency, mock-mode toggle, and a read-only model config viewer.
- **MOCK MODE** (`MOCK_MODE=true`, and automatic per vendor whenever that vendor's key is empty): adapters return deterministic fake text, placeholder images, and a short placeholder video with simulated latency. The whole app must be fully usable with zero keys.
- Put ALL model IDs, pricing and capabilities in one file, `src/config/models.ts`. Do not hardcode model names anywhere else. Use each vendor's current best models per capability and add a comment telling the user to verify IDs against vendor docs:
  - Text/reasoning: OpenAI flagship GPT, Claude's latest Opus/Sonnet, Gemini Pro
  - Image: OpenAI `gpt-image-1` (or newer), Gemini's native image model
  - Video: OpenAI Sora API, Gemini Veo API
  - Anthropic has no image or video generation.

## 3. The pipeline (stages)
Each stage consumes the structured output of earlier stages, so any vendor's output can feed any other vendor's stage.

| # | Stage | Output | Eligible vendors |
|---|---|---|---|
| 0 | Brief intake (product, audience, tone, duration, aspect ratio, brand notes) | user input | n/a |
| 1 | Script + storyboard beats | JSON | OpenAI, Claude, Gemini |
| 2 | Character sheet (appearance, wardrobe, personality, consistency tokens) | JSON | OpenAI, Claude, Gemini |
| 2b | Character sheet image (turnaround/reference render) | image | OpenAI, Gemini |
| 3 | Scene/setting (location, props, time of day, palette, mood) | JSON | OpenAI, Claude, Gemini |
| 4 | Actions/blocking per shot | JSON | OpenAI, Claude, Gemini |
| 5 | Lighting design per shot | JSON | OpenAI, Claude, Gemini |
| 6 | Camera plan (angle, lens, movement, framing) | JSON | OpenAI, Claude, Gemini |
| 7 | Keyframe images per shot | image | OpenAI, Gemini |
| 8 | Final video (per shot, then stitched) | video | OpenAI (Sora), Gemini (Veo) |

**Capability matrix rule:** a vendor only runs a stage the matrix allows. Claude competes in text stages 1–6 and is excluded from 2b, 7 and 8. The UI shows greyed "N/A — not production-fit" chips there and never schedules those runs. The matrix is data-driven config so it is easy to change.

Stages 1–6 output strict Zod-validated JSON using each vendor's structured-output/JSON mode, with one automatic repair retry on validation failure. Stages 2b, 7 and 8 take a "compiled prompt" built deterministically from stages 1–6 by one shared prompt-compiler.

## 4. Shared prompts and user customisation (critical fairness rule)
- Every stage has exactly ONE prompt template, shared by all vendors. There must be no vendor-specific prompt text anywhere. Vendor adapters may differ only in API parameters (structured-output mechanism, image size, etc.), never in prompt content.
- A **Prompt Editor** page lets the user edit each stage's template, the global style settings (tone, visual style, aspect ratio, duration, extra instructions) and the brief. Every edit applies to ALL vendors equally.
- Templates are versioned. Each stage run stores the prompt version and the exact final prompt text sent. Editing a template marks affected stage nodes as stale; re-running regenerates them for all eligible vendors together.
- Block prompt edits while a run is in progress.
- Compare View has a "Prompt used" drawer per stage showing the exact text each vendor received, with an "identical for all" check computed from the data, not assumed. In pipeline mode, the template is identical while filled-in upstream content differs (that difference is what is being compared) — state this in the UI.
- Add a unit test asserting that for any stage and input, the prompt sent to every vendor is byte-identical.

## 5. Two benchmark modes

### Mode A: Stage Benchmark (isolated)
Pick one stage and one or more briefs; run every eligible vendor on the **identical canonical input** (for stages after the first, a frozen "golden" upstream output) so only that stage differs. Show outputs side by side with metrics.

### Mode B: Pipeline Benchmark (end to end)
- **Pipeline Builder**: one vendor per stage from eligible options (e.g. "Claude script + OpenAI image + OpenAI video" vs "OpenAI script + OpenAI image + OpenAI video").
- Presets: All-OpenAI, All-Gemini, Claude text + OpenAI media, Claude text + Gemini media, Best-of-mix (filled from the user's own leaderboard).
- "Generate full matrix": cartesian product of eligible vendors per stage, with a **pre-run plan screen** showing number of pipelines, unique API calls after caching, estimated cost and time, a max-pipelines cap, a hard USD budget cap that aborts the run when exceeded, and an explicit Confirm button.
- **Caching/dedupe:** pipelines form a DAG; identical `(stage, vendor, model, promptVersion, inputHash)` nodes run once and are reused. Show "reused" badges in the plan and run view.

## 6. Metrics and scoring — HUMAN ONLY
- There is NO LLM-as-judge anywhere: no judge adapter method, no rubrics, no judge-score tables or UI.
- Auto-measured (not judged) metrics per stage run: latency (and time-to-first-token for text where available), tokens in/out, cost in USD from `models.ts`, success/failure, retries, schema validity, and a distinct "refused" status for vendor content-policy refusals.
- Human scoring in the Compare View:
  - Blind A/B voting with options: A wins / B wins / Tie / Both bad / Skip. Vendor names hidden until the vote is submitted.
  - Optional 1–5 stars per stage.
  - Votes can be cast per stage and for the whole pipeline. Skipped items are ignored in all stats.
- Leaderboard uses human votes only: win rate and Elo per vendor per stage and per full pipeline. Show the vote count beside every ranking and flag rankings with fewer than 5 votes as "low data". Cost and latency columns are shown alongside. Cost-vs-quality scatter plots human win rate against cost.

## 7. Pages / UX (dark, polished, cinematic)
1. **Dashboard** — recent runs, total spend vs budget, leaderboard summary.
2. **Briefs** — CRUD, with 3 seeded briefs (sneaker, skincare product, coffee brand).
3. **Prompt Editor** — section 4.
4. **Stage Benchmark** — Mode A.
5. **Pipeline Builder** — stepper with vendor dropdown per stage, N/A rules, presets, matrix generator, plan/cost screen.
6. **Run View** — live SSE progress as a DAG/timeline with per-node status, retry-failed-node and cancel. Runs persist in SQLite and resume after a server restart. A debug drawer shows redacted API call logs.
7. **Compare View (key screen)** — 2–6 pipelines as side-by-side columns headed like "Claude script → OpenAI image → OpenAI video"; rows are stages (script text, character sheet image, scene, action, lighting, camera, keyframes, final video); ONE synced play/pause/scrub control drives all videos; per-column metrics strip (total cost, total time); blind-mode toggle with vote buttons; "Prompt used" drawer; export as JSON and standalone HTML report.
8. **Leaderboard** — section 6.
9. **Settings** — section 2.

## 8. Architecture requirements
- `src/lib/providers/{openai,anthropic,gemini}.ts` implement one `ProviderAdapter` interface: `generateText`, `generateStructured<T>(zodSchema)`, `generateImage`, `generateVideo` (async submit → poll → download), each with `capabilities`, `estimateCost` and a mock implementation.
- `src/lib/pipeline/`: stage definitions (Zod schemas + prompt templates), prompt-compiler, DAG planner (dedupe/cache), orchestrator/runner, budget guard.
- Video: polling with exponential backoff and timeout, then download and persist. Stitch clips with ffmpeg (`fluent-ffmpeg`) if installed; otherwise play clips sequentially and show a one-line notice.
- Retries with jitter on 429/5xx, per-vendor concurrency limits, AbortController cancellation.
- Log every API call in an `api_calls` table (request summary, response summary, tokens, cost, latency, error), redacting secrets.
- DB tables: briefs, prompt_versions, runs, pipelines, stage_nodes (with input hash), artifacts, votes, api_calls.
- A failed node must not kill unrelated branches; downstream nodes of a failed node become "blocked".

## 9. Seed and smoke scripts
- `npm run seed` — creates sample briefs and a demo run in mock mode so Compare View is populated on first launch.
- `npm run smoke` — for use AFTER the user fills in `.env.local`. For each vendor with a key, make one tiny, cheap text call and report pass/fail. Image and video smoke tests are opt-in (`npm run smoke -- --media`) and must print an estimated cost and require typing `yes` before running. Never run `smoke` yourself with real keys; you do not have any.

## 10. Test suite (write these, all must pass)
Vitest: capability-matrix enforcement (Claude is never scheduled on image/video stages); DAG dedupe/cache; budget guard abort; Elo calculation; vote skipping excluded from stats; structured-output repair retry; byte-identical prompts across vendors; stale-node marking after a prompt edit.
Playwright (mock mode): visit every page; create a brief; build a pipeline; run a matrix; open Compare View; cast a blind vote and verify the reveal; check the leaderboard updates; check the Settings key-status never exposes a value.

## 11. Self-improvement loop (you do all of this, repeatedly)
Work in this order: scaffold → config/DB → provider adapters with mocks → stage schemas + prompt compiler → planner/orchestrator → API routes/SSE → UI pages (Compare View last) → seed → tests → README. Keep a todo list.

Then loop until Definition of Done is met:
1. Run `npx tsc --noEmit`, `npm run lint`, `npm run build`, `npm test`, and the Playwright suite. Fix every failure at the root cause.
2. Start the dev server in mock mode and use Playwright to take a screenshot of every page at desktop and mobile widths. Look at each screenshot yourself and critique it: layout bugs, overflow, unreadable text, empty states, missing loading/error states, inconsistent spacing, ugly or low-contrast areas. Rewrite the UI to fix them, then re-screenshot.
3. Test edge cases: failed node, refused stage, cancelled run, budget abort, server restart mid-run, empty database, no keys at all, one key only.
4. Re-read this entire spec line by line and check each requirement against the real app. Fix any gap.
Cap at 8 full loops; if something still fails after that, document it honestly in README "Known limitations" rather than hiding it.

## 12. Definition of Done
- [ ] `.env.example` and an empty `.env.local` exist; `.gitignore` covers `.env.local`; no real or fake keys anywhere in the repo
- [ ] `npm install && npm run dev` works from a clean clone, fully usable in mock mode with demo data seeded
- [ ] tsc, lint, build, unit tests and Playwright suite all pass
- [ ] Every page in section 7 exists, is visually polished in screenshots at desktop and mobile widths, and has loading, empty and error states
- [ ] Claude never appears in image/video stages; shared prompts are byte-identical (tested)
- [ ] No LLM-judge code remains; scoring is human-only with Elo and low-data flags
- [ ] README.md covers: what to do when the user returns (copy keys into `.env.local`, set `MOCK_MODE=false`, restart, press "Test connection", run `npm run smoke`), how mock mode works, how to add a vendor/model/stage, a Mermaid architecture diagram, spend-limit advice (set vendor-side monthly limits, start with one short brief; video is the expensive part), and Known limitations
- [ ] Final message to the user: a short report listing what was built, what was tested and how, what could NOT be tested (real vendor APIs, real Sora/Veo video), and the exact steps to add the API keys
