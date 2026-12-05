import { expect, test } from "@playwright/test";

// Runs against a fresh data-e2e/ database in mock mode (see playwright.config.ts).

test.describe.configure({ mode: "serial" });

test("visits every page without errors", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const pages: [string, RegExp][] = [
    ["/", /Dashboard/], ["/briefs", /Briefs/], ["/prompts", /Prompt Editor/], ["/stage-benchmark", /Stage Benchmark/],
    ["/pipeline", /Pipeline Builder/], ["/runs", /Runs/], ["/compare", /Compare/], ["/leaderboard", /Leaderboard/], ["/settings", /Settings/],
  ];
  for (const [url, h1] of pages) {
    await page.goto(url);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(h1);
  }
  expect(errors).toEqual([]);
});

test("briefs: 3 seeded, create a new one", async ({ page }) => {
  await page.goto("/briefs");
  await expect(page.getByTestId("brief-card")).toHaveCount(3);
  await page.getByRole("button", { name: "New brief" }).click();
  await page.getByLabel("Name").fill("E2E brief");
  await page.getByLabel("Product").fill("Test Kettle");
  await page.getByLabel("Audience").fill("Tea drinkers");
  await page.getByRole("button", { name: "Save brief" }).click();
  await expect(page.getByTestId("brief-card")).toHaveCount(4);
  await expect(page.getByText("Test Kettle")).toBeVisible();
});

test("pipeline builder: Claude is N/A for image and video, then run a matrix", async ({ page }) => {
  await page.goto("/pipeline");
  const video = page.getByLabel("Vendor for Final video");
  await expect(video.locator("option", { hasText: "Claude" })).toHaveCount(0);
  await expect(video.locator("option", { hasText: "OpenAI" })).toHaveCount(0); // Sora API shut down
  await expect(video.locator("option", { hasText: "Gemini" })).toHaveCount(1);
  await expect(page.getByLabel("Vendor for Keyframe images").locator("option", { hasText: "Claude" })).toHaveCount(0);
  await expect(page.getByLabel("Vendor for Script + storyboard beats").locator("option", { hasText: "Claude" })).toHaveCount(1);
  await expect(page.getByText("N/A — not production-fit").first()).toBeVisible();

  await page.getByRole("tab", { name: "Full matrix" }).click();
  await expect(page.getByTestId("combo-count")).toHaveText(/6 combinations/); // 3 text x 2 image x 1 video (Sora is gone)
  // narrow it: untick Gemini text + Claude text -> 1 x 2 x 1 = 2
  const textGroup = page.locator("div.rounded-lg", { hasText: "Text stages 1–6" }).first();
  await textGroup.getByRole("checkbox").nth(1).uncheck();
  await textGroup.getByRole("checkbox").nth(2).uncheck();
  await expect(page.getByTestId("combo-count")).toHaveText(/2 combinations/);
  await page.getByRole("button", { name: /Review plan for 2 pipelines/ }).click();
  await expect(page.getByTestId("plan-totals")).toContainText("Pipelines");
  await expect(page.getByTestId("plan-totals")).toContainText("Unique API calls");
  await page.getByLabel(/Hard budget cap/).fill("50");
  await expect(page.getByText(/above the cap/)).toHaveCount(0);
  await page.getByRole("button", { name: "Confirm and run" }).click();
  await page.waitForURL(/\/runs\/.+/);
  await expect(page.getByTestId("pipeline-row")).toHaveCount(2);
  await expect(page.getByText("completed").first()).toBeVisible({ timeout: 60000 });
  await expect(page.getByTestId("node-cell").first()).toBeVisible();
});

test("compare view: blind vote hides then reveals vendor names", async ({ page }) => {
  // a two-pipeline run where every stage differs, so every row is votable
  const briefs = await (await page.request.get("/api/briefs")).json();
  const all = (v: string) => Object.fromEntries(["script","character","characterImage","scene","actions","lighting","camera","keyframes","video"].map((s) => [s, s === "video" ? "gemini" : v])); // only Gemini can make video
  const created = await (await page.request.post("/api/runs", { data: { kind: "pipeline", briefId: briefs[0].id, specs: [all("openai"), all("gemini")], runCapUsd: 50 } })).json();
  await page.goto(`/runs/${created.runId}`);
  await expect(page.getByText("completed").first()).toBeVisible({ timeout: 60000 });
  await page.getByRole("main").getByRole("link", { name: "Compare" }).click();
  await expect(page.getByTestId("compare-column")).toHaveCount(2);
  // blind: titles are generic and no vendor chip is rendered in the script row
  const titles = await page.getByTestId("column-title").allTextContents();
  expect(titles.every((t) => /^Pipeline [A-F]$/.test(t))).toBe(true);
  const row = page.getByTestId("stage-row-script");
  await expect(row.getByText("vendor hidden").first()).toBeVisible();
  await expect(row.getByText("OpenAI")).toHaveCount(0);
  await expect(row.getByText("Gemini")).toHaveCount(0);

  // pick pair A/B explicitly then vote at stage level
  await page.getByTestId("vote-script").getByRole("button", { name: "A wins" }).click();
  await expect(page.getByTestId("voted-script")).toContainText("You voted");
  await expect(page.getByTestId("voted-script")).toContainText("Revealed");
  await expect(row.getByText("vendor hidden")).toHaveCount(0); // both voted columns are now revealed
  await expect(row.getByText(/OpenAI|Gemini/).first()).toBeVisible();
  // voting buttons are now locked for this pair
  await expect(page.getByTestId("vote-script").getByRole("button", { name: "A wins" })).toBeDisabled();

  // whole-pipeline vote reveals the column titles
  await page.getByTestId("vote-pipeline").getByRole("button", { name: "B wins" }).click();
  await expect(page.getByTestId("pipeline-revealed")).toContainText("Revealed");

  // a skip vote is accepted too
  await page.getByTestId("vote-camera").getByRole("button", { name: "Skip" }).click();
  await expect(page.getByTestId("voted-camera")).toBeVisible();

  // prompt drawer shows the computed identical-for-all check
  await page.getByTestId("prompt-btn-scene").click();
  await expect(page.getByTestId("prompt-checks")).toContainText("Prompt template identical for all vendors");
  await page.keyboard.press("Escape");

  // synced control exists
  await expect(page.getByTestId("sync-play")).toBeVisible();
});

test("leaderboard updates after voting and flags low data", async ({ page }) => {
  await page.goto("/leaderboard");
  await expect(page.getByTestId("lb-stage-script")).toContainText("votes");
  await expect(page.getByTestId("lb-stage-script").getByText("low data").first()).toBeVisible();
  await page.getByRole("tab", { name: "Full pipelines" }).click();
  await expect(page.getByTestId("lb-pipelines")).toBeVisible();
  await expect(page.getByTestId("lb-pipelines").getByText("low data").first()).toBeVisible();
  // skipped camera vote is ignored: camera stage shows 0 votes
  await page.getByRole("tab", { name: "Per stage" }).click();
  await expect(page.getByTestId("lb-stage-camera")).toContainText("0 votes");
});

test("prompt editor: edit marks stale and re-run reuses unchanged nodes", async ({ page }) => {
  await page.goto("/prompts");
  await page.getByRole("button", { name: /Lighting design/ }).click();
  const ta = page.getByLabel(/Template \(version/);
  await ta.fill((await ta.inputValue()) + "\nPrefer practical light sources.");
  await page.getByRole("button", { name: /Save as v2/ }).click();
  await expect(page.getByText(/now marked stale/)).toBeVisible();
  await page.goto("/runs");
  await page.getByTestId("run-row").first().getByRole("link").first().click();
  await expect(page.getByText(/stale/).first()).toBeVisible();
  await page.getByRole("button", { name: /Re-run \d+ stale/ }).click();
  await page.waitForURL(/\/runs\/.+/);
  await expect(page.getByText("reused").first()).toBeVisible({ timeout: 60000 });
});

test("settings never exposes a key value and mock toggle works", async ({ page }) => {
  await page.goto("/settings");
  for (const v of ["openai", "anthropic", "gemini"]) {
    await expect(page.getByTestId(`key-status-${v}`)).toHaveText(/present|missing/);
  }
  const html = await page.content();
  expect(html).not.toMatch(/sk-[A-Za-z0-9_-]{10,}/);
  expect(html).not.toMatch(/AIza[0-9A-Za-z_-]{10,}/);
  const res = await page.request.get("/api/settings");
  const body = JSON.stringify(await res.json());
  expect(body).not.toMatch(/sk-[A-Za-z0-9_-]{10,}/);
  expect(Object.keys((await res.json()).keys[0]).sort()).toEqual(["env", "label", "mocked", "present", "vendor"]);
  await page.getByRole("button", { name: "Test connection" }).first().click();
  await expect(page.getByRole("status").first()).toBeVisible();
  await expect(page.getByRole("switch", { name: "Mock mode" })).toBeChecked();
});
