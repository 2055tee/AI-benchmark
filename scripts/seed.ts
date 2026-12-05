// npm run seed: sample briefs + a demo run, always in mock mode (never spends money).
import fs from "node:fs";

if (fs.existsSync(".env.local")) process.loadEnvFile(".env.local");
process.env.ADPIPE_FORCE_MOCK = "1";
process.env.MOCK_MODE = "true";
process.env.MOCK_LATENCY_MS ??= "60";

async function main() {
  const { ensureBooted } = await import("../src/lib/boot");
  const { hasDemo, seedDemo, waitForRuns } = await import("../src/lib/demo");
  const { listBriefs } = await import("../src/lib/pipeline/service");
  ensureBooted();
  console.log(`Briefs: ${listBriefs().length} (3 seeded on first launch)`);
  if (hasDemo()) {
    console.log("Demo run already exists. Nothing to do.");
    return;
  }
  const ids = seedDemo();
  console.log("Running demo (mock mode)...");
  await waitForRuns(ids);
  console.log(`Done. Demo runs: ${ids.join(", ")}`);
  console.log("Open http://localhost:3000 and use the Compare View.");
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
