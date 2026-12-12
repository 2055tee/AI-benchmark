# AdPipe Bench

> **Coming back to this project? Start with [`docs/KNOWLEDGE.md`](docs/KNOWLEDGE.md)**: what was built, what works,
> what doesn't, what gives better ads and why, the run archive and next steps (MVP wrap-up, 2026-12-12).
> The main pipeline is now the **Director pipeline** (`/director`). The rest of this README describes the original
> benchmark app ("Legacy pipeline") and is partly out of date: the stack is now Next.js 16 and there are 167 unit tests.
> Mock mode is on.

A benchmark website for AI **advertisement-creation pipelines**. It compares OpenAI, Claude (Anthropic) and Gemini (Google) at every stage of the pipeline, and assembles full end-to-end pipelines where each stage can use a different vendor's model. **Humans are the only judges**: there is no LLM-as-judge anywhere.

```
brief -> script -> character -> character image -> scene -> actions -> lighting -> camera -> keyframes -> video
```

Stack: Next.js 15 (App Router) · TypeScript strict · Tailwind · SQLite (Drizzle + better-sqlite3) · Zod · official `openai`, `@anthropic-ai/sdk`, `@google/genai` SDKs · SSE for live progress · p-limit · Vitest · Playwright · Recharts.

## Quick start (works with zero keys)

```bash
npm install
npm run seed     # optional: 3 sample briefs + a demo run in mock mode
npm run dev      # http://localhost:3000
```

`npm run dev` alone also works: briefs and default prompts are created on first launch, and the Dashboard has a **Load demo data** button.

## When you come back: switching to real vendors

1. Open `.env.local` and paste your keys (it already exists, with empty values):
   ```
   OPENAI_API_KEY=
   ANTHROPIC_API_KEY=
   GEMINI_API_KEY=
   MOCK_MODE=true
   MONTHLY_BUDGET_USD=20
   ```
2. Set `MOCK_MODE=false`.
3. Restart the server (`npm run dev`).
4. Open **Settings** and press **Test connection** for each vendor (a free model lookup, no tokens spent).
5. Run `npm run smoke`: one tiny, cheap text call per vendor that has a key, with PASS/FAIL per vendor.
   Image and video checks are opt-in: `npm run smoke -- --media` prints an estimated cost and requires you to type `yes`.
6. **Before spending real money, verify every model ID and price in `src/config/models.ts`** against each vendor's docs. They were written from memory and cannot be checked offline.

Keys are read only on the server from `.env.local`. The Settings page shows present/missing, never the value. A vendor with an empty key stays mocked even when `MOCK_MODE=false`, so "one key only" works.

## How mock mode works

`MOCK_MODE=true` (or an empty key for a vendor) makes that vendor's adapter return deterministic fake output with simulated latency:

- **Text/JSON**: generated from word banks, seeded by vendor + stage + prompt text. It goes through the same Zod validation and repair path as real output.
- **Images**: generated SVG placeholders. **Video**: short placeholder MP4s from `assets/` (stitched with ffmpeg when available). Colours depend only on a seed, never on the vendor, so blind voting stays blind.
- **Cost** is simulated using the real prices in `models.ts`, so the budget guard behaves the same. It is shown separately from real spend and never counts against the monthly budget.
- **Edge-case directives** (mock mode only) can be put in a brief's *Brand notes* to force behaviour: `[[fail:openai:scene]]`, `[[refuse:gemini:lighting]]`, `[[badjson:anthropic:script]]` (first reply is invalid JSON, so the repair retry runs). `*` works as a wildcard for vendor or stage.
- `MOCK_LATENCY_MS` caps simulated latency (used by tests).

## The pages

| Page | Purpose |
|---|---|
| Dashboard | Recent runs, spend vs budget, leaderboard summary, demo loader |
| Briefs | CRUD, 3 seeded briefs (sneaker, skincare, coffee) |
| Prompt Editor | One shared template per stage + global style; versioned; blocked while a run is active |
| Stage Benchmark | Mode A: one stage, every eligible vendor, identical frozen "golden" upstream input |
| Pipeline Builder | Mode B: vendor per stage, presets, full-matrix generator, pre-run plan screen |
| Runs / Run View | Live SSE timeline per pipeline and node, retry, cancel, re-run stale, redacted API log |
| Compare | 2–6 pipelines side by side, blind A/B voting, synced video, prompt drawer, JSON/HTML export |
| Leaderboard | Human-vote Elo and win rate per stage and per pipeline, low-data flags, cost-vs-quality chart |
| Settings | Key status, test connection, mock toggle, budget, concurrency, model/capability viewer |

### Fairness rules (enforced and tested)

- Every stage has exactly **one** prompt template shared by all vendors. Adapters differ only in API parameters (structured-output mechanism, image size, etc.), never prompt text. A unit/integration test asserts the stored prompts are byte-identical across vendors for every stage.
- The Compare View "Prompt used" drawer computes "identical for all" from stored data. In pipeline mode the template is identical but the filled-in upstream content differs, and the UI says so.
- The **capability matrix** (`src/config/capabilities.ts`) is data. Claude is excluded from character image, keyframes and video: the UI shows greyed "N/A — not production-fit" chips and the planner refuses to schedule it.
- Scoring is human only: blind A/B (A wins / B wins / Tie / Both bad / Skip), optional 1–5 stars, per stage and per whole pipeline. Skipped votes are ignored everywhere. "Both bad" is counted as a vote but does not move Elo or win rate. Rankings under 5 votes show "low data".

## Architecture

```mermaid
flowchart LR
  UI[Next.js pages] -->|fetch / SSE| API[Route handlers]
  API --> SVC[service.ts: plan + create run]
  SVC --> PLAN[planner.ts: DAG, dedupe, cache keys]
  SVC --> DB[(SQLite data/app.db)]
  API --> RUN[runner.ts: scheduler, p-limit per vendor, budget guard]
  RUN --> COMP[compiler.ts: ONE shared prompt compiler]
  RUN --> PROV{ProviderAdapter}
  PROV --> OAI[openai.ts]
  PROV --> ANT[anthropic.ts]
  PROV --> GEM[gemini.ts]
  PROV --> MOCK[mock.ts]
  RUN --> MEDIA[(data/media + ffmpeg stitch)]
  RUN --> DB
  RUN -. events .-> SSE[/api/runs/:id/events/]
  VOTES[votes.ts] --> DB
  VOTES --> ELO[elo.ts]
```

Key modules:

- `src/config/models.ts`: **all** model IDs, prices and capabilities. No model name appears anywhere else.
- `src/config/capabilities.ts`: stage list and the vendor-per-stage matrix.
- `src/lib/providers/`: `ProviderAdapter` interface; `BaseAdapter` implements mock routing, retry with jitter on 429/5xx, Zod validation, the single automatic **repair retry**, cost, and call logging with secret redaction.
- `src/lib/pipeline/`: stage definitions (Zod schemas + default templates), prompt compiler, planner, runner, budget guard, golden upstream.
- Node dedupe key = `(stage, vendor, model, promptVersion, styleVersion, briefHash, upstream node keys)`. Identical nodes run once, and nodes that succeeded in earlier runs are reused (shown as "reused").
- **Budget guard** reserves each node's estimated cost before it starts, so parallel nodes cannot overshoot together. It aborts the run when the cap would be exceeded.
- **Resume after restart**: on boot, runs left in `running` are restarted (`src/instrumentation.ts` → `boot.ts`).

## How to add things

- **A model**: edit the entry in `src/config/models.ts` (ID and pricing). Nothing else changes.
- **A vendor**: add it to `Vendor`/`VENDORS`/`MODELS` in `models.ts`, add a column in `CAPABILITY_MATRIX`, create `src/lib/providers/<vendor>.ts` extending `BaseAdapter` (implement `rawText`, `rawStructured`, `rawImage`, `rawVideo`, `testConnection`), and register it in `src/lib/providers/index.ts`. Add its key env var to `VENDOR_KEY_ENV`, `.env.example` and `src/config/env.ts` consumers; add colours in `components/ui.tsx`.
- **A stage**: add its id to `StageId`/`STAGE_ORDER`/`CAPABILITY_MATRIX`, define it in `src/lib/pipeline/stages.ts` (schema, dependencies, default template), add any placeholders in `compiler.ts`, and add a mock generator in `providers/mock.ts` for text stages.
- **Change who can run a stage**: edit `CAPABILITY_MATRIX` only.

## Tests

```bash
npx tsc --noEmit
npm run lint        # eslint (flat config in eslint.config.mjs)
npm run build
npm test            # Vitest: 41 tests
npm run test:e2e    # Playwright, mock mode, fresh data-e2e/ database on port 3100
```

Vitest covers: capability matrix, DAG dedupe/cache, budget guard (including parallel reservation), Elo, skipped votes, structured-output repair, byte-identical prompts, stale marking, failed/refused/cancelled nodes, budget abort, retry, and resume after restart. Playwright covers every page, brief creation, building and running a matrix, the Compare View blind vote and reveal, leaderboard updates, the stale/re-run flow, and that Settings never exposes a key.

## Spend-limit advice

- **Set a monthly spend limit on each vendor's own dashboard.** The in-app caps are a second line of defence, not the first.
- Start with **one short brief** (the seeded briefs are 12 s) and one pipeline.
- **Video is the expensive part.** At the configured prices a 12 s all-OpenAI or all-Gemini pipeline costs far more than all the text stages combined. Use Stage Benchmark on text stages first, and run the full video matrix last.
- The plan screen shows estimated cost and a hard per-run cap before anything runs. A run whose estimate is above its cap will abort part-way.
- Identical nodes are cached, so re-running after a prompt edit only pays for the stages that changed.

## Known limitations

- **Tested against the real APIs on 2026-11-28:** all six text stages on OpenAI (gpt-6.2-sol), Claude (claude-opus-5-5) and Gemini (gemini-3.1-pro-preview), plus OpenAI and Gemini images. **Real video (Gemini Omni Flash) has not been run yet**: run `npm run smoke -- --media` once before a full pipeline.
- Model IDs in `models.ts` were checked against each vendor's model list on 2026-11-28. Prices are from vendor pages and approximate.
- **ByteDance (BytePlus ModelArk)** competes on image (Seedream 5.5) and video (Seedance 2.5 Flash) only; it is wired in but **not yet tested against the real API** (needs `ARK_API_KEY`; run `npm run smoke -- --media`). Seedance makes clips of at least 4 s, and cannot combine a first frame with reference images, so it starts each clip on the keyframe.
- OpenAI has no video stage (the Sora API was shut down on 2026-09-24), so Gemini is the only video vendor. Veo was shut down on the Gemini API on 2026-10-22; the app uses its replacement, Gemini Omni Flash.
- Each video clip **starts on its shot's keyframe** and uses the **character sheet as a reference** (Gemini Omni first frame + image reference). Pipelines that differ only in image vendor therefore get different videos. A pipeline that skips the image stages gets text-to-video.
- Estimated cost and time are rough heuristics (shot count is assumed from duration).
- Text TTFT is measured only for plain text calls; structured (JSON) calls do not stream, so TTFT is shown as "—" for real structured stages.
- Stitching needs ffmpeg. Without it, clips play one after another with a notice. The synced Compare control still drives all columns.
- The job runner is in-process: one server process only, no multi-instance coordination. SSE reconnects fall back to polling.
- Prompt versions pin each run to the exact template used; editing the brief or style after a run does not change past runs (they hold snapshots).
- Elo depends on vote order and is intended as a rough ranking; with few votes, treat it as low-confidence (flagged).
- On narrow screens the Compare View scrolls horizontally, one column at a time.
- `fluent-ffmpeg` is deprecated upstream but still works; `next lint` prints a deprecation notice.
- No authentication: this is a local single-user tool. Do not expose it publicly.
