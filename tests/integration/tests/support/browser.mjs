import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const STORAGE_KEY = "ai-yygu-local-storage";

export function uiDir(runId) {
  const dir = join(ROOT, ".artifacts", runId, "ui");
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Returns null when Playwright or its browser binary is unavailable. */
export async function openBrowser({ headless = true } = {}) {
  let chromium;
  try {
    ({ chromium } = await import("playwright"));
  } catch {
    return null;
  }
  try {
    const browser = await chromium.launch({ headless });
    return browser;
  } catch {
    return null;
  }
}

/** Persists the API token where the V3 UI expects it, then the UI acts as that user. */
export async function login(page, { token }) {
  await page.addInitScript(
    ([key, value]) => {
      window.localStorage.setItem(key, value);
    },
    [STORAGE_KEY, JSON.stringify({ state: { token }, version: 0 })],
  );
}

export function watchPage(page) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().includes("favicon")) {
      errors.push(`console: ${message.text()}`);
    }
  });
  return errors;
}

export async function screenshotOnFailure(page, runId, name) {
  const path = join(uiDir(runId), `${name}.png`);
  await page.screenshot({ path, fullPage: true }).catch(() => undefined);
  return path;
}
