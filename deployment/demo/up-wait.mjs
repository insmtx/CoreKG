/** Polls the web entrypoint until it answers, so seed and acceptance run on a live stack. */
export async function waitForReady({ url, timeoutMs = 180_000, intervalMs = 2_000 }) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "no attempt";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
      if (response.ok) return;
      lastError = `status ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`timed out waiting for ${url}: ${lastError}`);
}

const isMain = process.argv[1]?.endsWith("up-wait.mjs") ?? false;
if (isMain) {
  const webUrl = (process.env.WEB_URL ?? "http://127.0.0.1:8088").replace(/\/+$/, "");
  await waitForReady({ url: `${webUrl}/healthz` });
  console.log(`stack ready at ${webUrl}`);
}
