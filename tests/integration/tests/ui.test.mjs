import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { loadConfig } from "../config.mjs";
import { login as loginUi, openBrowser, screenshotOnFailure, watchPage } from "./support/browser.mjs";
import { login as apiLogin, testConfig } from "./support/context.mjs";

const config = testConfig();
const models = loadConfig();
const runId = config.runId;

let browser;
let token;

before(async () => {
  browser = await openBrowser({ headless: process.env.UI_HEADLESS !== "false" });
  if (browser === null) return;
  token = (await apiLogin(config)).token;
});

after(async () => {
  if (browser !== null) await browser.close();
});

async function run(t, name, fn, { checkErrors = true } = {}) {
  if (browser === null) {
    t.skip("Playwright or its browser binary is not installed: cd tests/integration && pnpm install --ignore-workspace && pnpm exec playwright install chromium");
    return;
  }
  const page = await browser.newPage();
  const errors = watchPage(page);
  try {
    await fn(page);
    if (checkErrors) {
      const fatal = errors.filter((entry) => entry.startsWith("pageerror:"));
      assert.deepEqual(fatal, [], `${name}: uncaught browser errors`);
    }
  } catch (error) {
    const path = await screenshotOnFailure(page, runId, name.replace(/\s+/g, "-"));
    error.message = `${error.message} (screenshot: ${path}; browser errors: ${errors.join(" | ") || "none"})`;
    throw error;
  } finally {
    await page.close();
  }
}

test("the admin UI redirects unauthenticated visitors to login", async (t) => {
  await run(t, "redirect", async (page) => {
    await page.goto(`${config.baseUrl}/admin/models`, { waitUntil: "domcontentloaded" });
    await page.waitForURL(/\/login/, { timeout: 30_000 });
  }, { checkErrors: false });
});

test("the model page shows the seeded providers and profiles", async (t) => {
  await run(t, "models", async (page) => {
    await loginUi(page, { token });
    await page.goto(`${config.baseUrl}/admin/models`, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "模型管理" }).waitFor({ timeout: 30_000 });

    const providers = page.locator("table").filter({ has: page.getByRole("columnheader", { name: "Base URL" }) });
    await providers.locator("tbody tr").first().waitFor({ timeout: 30_000 });
    assert.ok((await providers.locator("tbody tr").count()) >= 1, "no provider rows");
    assert.equal(
      await providers.getByRole("cell", { name: models.modelBaseUrl, exact: true }).count(),
      1,
      "seeded provider is not rendered",
    );

    const profiles = page.locator("table").filter({ has: page.getByRole("columnheader", { name: "维度" }) });
    await profiles.locator("tbody tr").first().waitFor({ timeout: 30_000 });
    const rows = await profiles.locator("tbody tr").count();
    assert.ok(rows >= 4, `only ${rows} profile rows`);
    const text = await profiles.innerText();
    for (const scene of ["qa", "embedding", "rerank", "extraction"]) {
      assert.match(text, new RegExp(`\\b${scene}\\b`), `missing ${scene} profile`);
    }
    assert.match(text, /1024/, "embedding dimensions are not shown");
  });
});

test("the UI runs a real model probe", async (t) => {
  await run(t, "probe", async (page) => {
    await loginUi(page, { token });
    await page.goto(`${config.baseUrl}/admin/models`, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "模型管理" }).waitFor({ timeout: 30_000 });
    const profiles = page.locator("table").filter({ has: page.getByRole("columnheader", { name: "维度" }) });
    await profiles.getByRole("button", { name: "连通性测试" }).first().waitFor({ timeout: 30_000 });
    await profiles.getByRole("button", { name: "连通性测试" }).first().click();
    await page.getByText(/正常 \d+ms/).first().waitFor({ timeout: 120_000 });
  });
});

test("integration settings and bootstrap status render", async (t) => {
  await run(t, "settings", async (page) => {
    await loginUi(page, { token });
    await page.goto(`${config.baseUrl}/admin/integrations`, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "集成配置" }).waitFor({ timeout: 30_000 });

    await page.goto(`${config.baseUrl}/bootstrap`, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "已初始化" }).waitFor({ timeout: 30_000 });
  });
});
