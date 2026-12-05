// npm run smoke        -> one tiny text call per vendor that has a key (cheap models)
// npm run smoke -- --media -> also 1 image + 1 short video per capable vendor (prints cost, asks for "yes")
import fs from "node:fs";
import readline from "node:readline/promises";

if (fs.existsSync(".env.local")) process.loadEnvFile(".env.local");
process.env.ADPIPE_FORCE_REAL = "1";

async function main() {
  const { VENDORS, VENDOR_LABEL, CHEAP_TEXT_MODEL, MODELS } = await import("../src/config/models");
  const { hasKey } = await import("../src/config/env");
  const { getAdapter } = await import("../src/lib/providers");
  const media = process.argv.includes("--media");
  let failed = 0;

  for (const v of VENDORS) {
    if (!CHEAP_TEXT_MODEL[v]) {
      console.log(`SKIP  ${VENDOR_LABEL[v]} text: no text model (image/video only; use --media)`);
      continue;
    }
    if (!hasKey(v)) {
      console.log(`SKIP  ${VENDOR_LABEL[v]}: no key in .env.local`);
      continue;
    }
    try {
      const r = await getAdapter(v).generateText({ system: "Reply briefly.", prompt: "Reply with the single word: ok", model: CHEAP_TEXT_MODEL[v] });
      console.log(`PASS  ${VENDOR_LABEL[v]} text (${CHEAP_TEXT_MODEL[v]}) ${r.latencyMs}ms ~$${r.costUsd.toFixed(5)}`);
    } catch (e) {
      failed++;
      console.log(`FAIL  ${VENDOR_LABEL[v]} text: ${String((e as Error).message).slice(0, 200)}`);
    }
  }

  if (media) {
    const capable = VENDORS.filter((v) => hasKey(v) && (MODELS[v].image || MODELS[v].video));
    let est = 0;
    for (const v of capable) est += (MODELS[v].image?.pricing.perImage ?? 0) + (MODELS[v].video?.pricing.perSecond ?? 0) * 4;
    console.log(`\nMedia smoke makes 1 image + 1 four-second video per capable vendor (${capable.join(", ") || "none"}).`);
    console.log(`Estimated cost: ~$${est.toFixed(2)}. Video is the expensive part.`);
    if (!capable.length) return;
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const ans = (await rl.question('Type "yes" to continue: ')).trim().toLowerCase();
    rl.close();
    if (ans !== "yes") {
      console.log("Aborted. No media calls were made.");
      return;
    }
    for (const v of capable) {
      const a = getAdapter(v);
      try {
        const img = await a.generateImage({ prompt: "Product photo of a neon lime running sneaker on a wet city street at dawn, cinematic", aspectRatio: "1:1" });
        console.log(`PASS  ${VENDOR_LABEL[v]} image ${img.latencyMs}ms ~$${img.costUsd.toFixed(3)}`);
      } catch (e) {
        failed++;
        console.log(`FAIL  ${VENDOR_LABEL[v]} image: ${String((e as Error).message).slice(0, 200)}`);
      }
      try {
        const vid = await a.generateVideo({ prompt: "A runner in neon lime sneakers jogs past a rain-soaked city street at dawn, cinematic", aspectRatio: "16:9", durationSec: 4 });
        console.log(`PASS  ${VENDOR_LABEL[v]} video ${Math.round(vid.latencyMs / 1000)}s ~$${vid.costUsd.toFixed(2)}`);
      } catch (e) {
        failed++;
        console.log(`FAIL  ${VENDOR_LABEL[v]} video: ${String((e as Error).message).slice(0, 200)}`);
      }
    }
  }
  if (failed) process.exitCode = 1;
}

main().then(() => process.exit(process.exitCode ?? 0));
