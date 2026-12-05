# AdPipe Bench: cost plan for 1–2 full pipeline runs

> **Update 2026-11-28 (supersedes the Veo and Gemini 2.5 parts below).** Google shut down Veo on the Gemini API on 2026-10-22. The app now makes video with **Gemini Omni 1.2 Flash** (`gemini-omni-1.2-flash`), billed by output tokens at about **$0.10 per second** of 720p video (5,792 tokens/s at $17.50 per 1M), so a 12 s ad is about **$1.20**. There is no cheaper "Lite" video tier any more. Gemini 2.5 models are refused for new API users, so the app now uses `gemini-3.1-pro-preview` for text ($2 / $12 per 1M tokens) and `gemini-nano-banana-2.1` for images ($0.034). With that, one all-Gemini pipeline is about **$1.50**.
>
> **Update 2026-11-28 (later): video now uses the images.** Each video clip starts on its shot's keyframe and uses the character sheet as a reference, so the image vendor shapes the video. A different image vendor therefore means a different video: the 3 text × 2 image matrix makes **6 videos**, not 3. Omni also makes clips of at least 3 s, so a 4-shot plan is about 12 s of video whatever the brief says. A 6-pipeline matrix is now about **$9** (6 × 12 s × $0.10 + about $1.80 of text and images).

Prices checked on **2026-11-26** from the vendors' own pages (links at the bottom). Everything marked *(est.)* is my estimate, not a vendor number. Re-check before paying, because these prices change often.

## TL;DR

- **Top up (pay-as-you-go). Do not buy a monthly plan.** ChatGPT Plus/Pro, Claude Pro/Max and Google AI Pro/Ultra are chat subscriptions. As far as I can tell they do not include API usage, and this app calls the API. The only plan I saw that bundles API credit is ChatGPT **Business** ("up to $500/month in API credits", 2+ seats). That covers OpenAI only, and OpenAI has no video API any more (below), so it is not worth it here. I did not read the fine print.
- **Video is the whole bill.** Text is cents, images are cents to a dollar, and a 12 s video is $0.36 to $4.80 *per clip*.
- **Sora is gone.** OpenAI shut down the Sora 2 API on 2026-09-24. Claude has no image or video API either. So **Gemini (Veo) is the only vendor that can make the final video**. A "full pipeline" with OpenAI or Claude video is no longer possible.
- **Suggested budget:** about **$10–15** covers one cheap full pipeline plus a text-only comparison across all three vendors. The full vendor matrix on one brief is about **$4–6** on Veo Lite/Fast, or about **$17** on full-quality Veo.

## Current prices (USD)

### Text, per 1M tokens (input / output)

| Vendor | Model | Input | Output |
|---|---|---|---|
| OpenAI | gpt-6.2-sol | 2.00 | 10.00 |
| OpenAI | gpt-6.2-astra (top) | 8.00 | 40.00 |
| Anthropic | Claude Haiku 5.5 | 0.10 | 0.50 |
| Anthropic | Claude Sonnet 5.5 | 2.00 | 10.00 |
| Anthropic | Claude Opus 5.5 | 4.00 | 20.00 |
| Anthropic | Claude Fable 5.2 (top) | 8.00 | 40.00 |
| Google | Gemini 3.1 Flash-Lite | 0.25 | 1.50 |
| Google | Gemini 3.5 Flash | 1.50 | 9.00 |
| Google | Gemini 3.1 Pro Preview | 2.00 | 12.00 |
| Google | Gemini 4 Hydrogen / Neon | 1.50 / 3.00 | 7.50 / 15.00 |

### Images

| Vendor | Model | Price |
|---|---|---|
| OpenAI | gpt-image-2.6-sunburst / -flare | token-priced: image output $30 per 1M tokens, so about $0.05–0.20 per image *(est.)* |
| Google | Nano Banana 2.1 (1K) | $0.034 |
| Google | Nano Banana 2 (1K) | $0.067 |
| Google | Nano Banana Pro (1K/2K) | $0.134 |
| Anthropic | none | no image generation |

### Video, per second of output *(Google lists "per 1 count"; I read that as one second)*

| Model | Silent | With audio |
|---|---|---|
| Veo 3.1 Lite (720p) | 0.03 | 0.05 |
| Veo 3.1 Fast (720p) | 0.08 | 0.10 |
| Veo 3.1 (720p/1080p) | 0.20 | 0.40 |
| OpenAI Sora 2 | **shut down 2026-09-24** | |
| Anthropic | none | |

A 12 s clip is therefore **$0.36 to $4.80** depending on the Veo tier.

## Cost of one pipeline (12 s ad, about 5 images: 1 character + 4 keyframes)

Assumes about 15k input and 10k output tokens across the 6 text stages. Reasoning models can use more, so allow up to 2x on text.

| Pipeline | Text | Images | Video | Total |
|---|---|---|---|---|
| Cheapest, all Google (3.5 Flash, Nano Banana 2.1, Veo 3.1 Lite + audio) | 0.11 | 0.17 | 0.60 | **about $0.90** |
| Mid, all Google (3.1 Pro, Nano Banana 2, Veo 3.1 Fast + audio) | 0.15 | 0.34 | 1.20 | **about $1.70** |
| Quality, all Google (3.1 Pro, Nano Banana Pro, Veo 3.1 + audio) | 0.15 | 0.67 | 4.80 | **about $5.60** |
| Mixed: OpenAI or Claude text, Google images and video (Veo Fast) | 0.13–0.26 | 0.17–0.34 | 1.20 | **about $1.60–1.80** |

## "Lots of models": the full matrix on one brief

3 text vendors (OpenAI, Claude, Gemini) x 2 image vendors (OpenAI, Gemini) x 1 video vendor (Gemini) = **6 pipelines**. The planner dedupes shared nodes: text is paid 3 times (one chain per text vendor), images 6 times, and videos only **3 times**. Video is text-to-video from the compiled prompt and does not depend on the keyframe images, so pipelines with the same text vendor share one video.

| Video tier | Text (3 chains) | Images (6 sets) | Videos (3 x 12 s) | Total, 1 brief | 2 briefs |
|---|---|---|---|---|---|
| Veo 3.1 Lite + audio | 0.50 | 2.00 | 1.80 | **about $4** | about $9 |
| Veo 3.1 Fast + audio | 0.50 | 2.00 | 3.60 | **about $6** | about $12 |
| Veo 3.1 + audio | 0.50 | 2.00 | 14.40 | **about $17** | about $34 |

The matrix cost grows with every extra text chain, because each one needs its own video. To cut cost:
- Run **Stage Benchmark on text stages first**. It is cents, and it shows which text vendor wins.
- Then run the full video matrix with only the winners, or on Lite/Fast.
- Re-runs reuse cached nodes, so changing one late stage only pays for that stage and what follows it.

## Plan or top-up?

| Option | Verdict |
|---|---|
| Top up each API account (pay-as-you-go) | **Yes.** You pay only for what runs and can stop any time. |
| ChatGPT Plus/Pro, Claude Pro/Max, Google AI Pro/Ultra | **No.** Chat subscriptions, not API credit as far as I can tell. |
| ChatGPT Business (about $25/seat/month, 2+ seats, up to $500/month API credit) | Not worth it: OpenAI-only and it has no video API. |
| Free tiers | Fine for text-only tests. Anthropic gives new users some free credit. Veo has no free tier (older pricing snapshot; recheck). |

Suggested top-ups: **OpenAI $5**, **Anthropic $5**, **Google $10–25** (depends on the Veo tier). Set a monthly spend limit on each vendor's dashboard too. In the app, set the per-run cap in the plan screen (for example $2 for the first test).

## What changed in the app (done 2026-11-26)

- **Sora removed.** OpenAI is no longer eligible for the video stage. Gemini (Veo) is the only video vendor, so the full matrix is 3 text x 2 image x 1 video = 6 pipelines.
- **`src/config/models.ts` refreshed:** OpenAI text is now `gpt-6.2-sol` ($2/$10), OpenAI image is `gpt-image-2.6-sunburst` (about $0.10 per image, estimated), Claude Opus 5.5 is $4/$20, and Gemini video is `veo-3.1-fast-generate-001` ($0.10/s). **The OpenAI and Veo IDs are unverified against a live account.** Run `npm run smoke` before a real run.
- Gemini text and image still use `gemini-2.5-pro` and `gemini-2.5-flash-image`, whose prices are unchanged. Newer Gemini models exist (3.x and 4), but I did not verify their API IDs.

## Caveats

- Gemini numbers come from Google's **Vertex / Agent Platform** price page, because the Gemini API pricing page redirected to AI Studio and could not be read. Gemini API prices are normally the same, but check in AI Studio.
- Image counts, token counts and OpenAI per-image cost are my estimates.
- I did not check the account minimums for top-ups, rate-limit tiers or any Google Cloud free-trial credit.

## Sources

- OpenAI API pricing: https://developers.openai.com/api/docs/pricing
- OpenAI Business plans: https://openai.com/business/pricing/
- Anthropic pricing: https://platform.claude.com/docs/en/about-claude/pricing
- Google Gemini / Veo / image pricing (Vertex): https://cloud.google.com/model-garden/pricing
- Sora API shutdown and last prices (search results, secondary sources): https://developers.openai.com/api/docs/models/sora-2 and https://magichour.ai/blog/sora-2-pricing
