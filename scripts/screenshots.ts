// Screenshots every page at desktop and mobile widths into ./screenshots (used for the visual review loop).
import fs from "node:fs";
import { chromium } from "@playwright/test";

const BASE = process.env.BASE_URL ?? "http://localhost:3100";
const sizes = { desktop: { width: 1440, height: 900 }, mobile: { width: 390, height: 844 } };

async function main() {
  fs.mkdirSync("screenshots", { recursive: true });
  const browser = await chromium.launch();
  const runs: any[] = await (await fetch(`${BASE}/api/runs`)).json();
  const pipelineRun = runs.find((r) => r.kind === "pipeline");
  const pages: [string, string][] = [
    ["dashboard", "/"], ["briefs", "/briefs"], ["prompts", "/prompts"], ["stage-benchmark", "/stage-benchmark"], ["pipeline", "/pipeline"],
    ["runs", "/runs"], ["leaderboard", "/leaderboard"], ["settings", "/settings"],
  ];
  if (pipelineRun) {
    pages.push(["run-view", `/runs/${pipelineRun.id}`], ["compare", `/compare?run=${pipelineRun.id}`]);
  }
  for (const [name, size] of Object.entries(sizes)) {
    const ctx = await browser.newContext({ viewport: size, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    for (const [label, url] of pages) {
      await page.goto(BASE + url, { waitUntil: "networkidle" });
      await page.waitForTimeout(700);
      await page.screenshot({ path: `screenshots/${label}-${name}.png`, fullPage: label !== "compare" ? true : true });
    }
    await ctx.close();
  }
  await browser.close();
  console.log("screenshots done");
}
main().catch((e) => { console.error(e); process.exit(1); });
