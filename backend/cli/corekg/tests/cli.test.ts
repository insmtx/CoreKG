import { describe, expect, it, vi } from "vitest";
import { main, type KeyStore } from "../src/index.js";

const ENV = {
  COREKG_BASE_URL: "https://corekg.test",
  INSGRAPH_BASE_URL: "https://insgraph.test",
  COREKG_API_KEY: "test-key",
};

function memoryStore(): KeyStore & { value?: string } {
  return {
    get() {
      return this.value;
    },
    set(apiKey: string) {
      this.value = apiKey;
    },
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function capture() {
  const lines: string[] = [];
  return { lines, write: (line: string) => lines.push(line) };
}

describe("corekg CLI", () => {
  it("prints the package version", async () => {
    const stdout = capture();
    expect(await main(["--version"], { stdout: stdout.write, stderr: () => undefined })).toBe(0);
    expect(stdout.lines[0]).toMatch(/^corekg \d+\.\d+\.\d+/);
  });

  it("retrieves with the SDK contract", async () => {
    const calls: Array<{ url: URL; body: unknown }> = [];
    const response = { items: [], next_cursor: null };
    const stdout = capture();
    const code = await main(["retrieve", "hello", "--space", "spc1,spc2"], {
      env: ENV,
      stdout: stdout.write,
      stderr: () => undefined,
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        calls.push({
          url: input instanceof URL ? input : new URL(String(input)),
          body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
        });
        return json(response);
      }) as typeof fetch,
    });

    expect(code).toBe(0);
    expect(calls[0]?.url.pathname).toBe("/v3/retrieval/query");
    expect(calls[0]?.body).toEqual({
      space_public_ids: ["spc1", "spc2"],
      query: "hello",
    });
    expect(JSON.parse(stdout.lines[0] ?? "")).toEqual(response);
  });

  it("drives device login start and poll and stores the key", async () => {
    const store = memoryStore();
    const stdout = capture();
    const fetch = vi.fn(async (input: string | URL | Request) => {
      const url = input instanceof URL ? input : new URL(String(input));
      if (url.pathname.endsWith("/auth/cli/start")) {
        return json({
          device_code: "dev-1",
          user_code: "ABCD1234",
          expires_in: 60,
          interval: 0,
        });
      }
      return json({ status: "approved", api_key: "yg-new-key" });
    });

    const code = await main(["login"], {
      env: { COREKG_BASE_URL: ENV.COREKG_BASE_URL, INSGRAPH_BASE_URL: ENV.INSGRAPH_BASE_URL },
      store,
      stdout: stdout.write,
      stderr: () => undefined,
      fetch: fetch as typeof globalThis.fetch,
      sleep: async () => undefined,
    });

    expect(code).toBe(0);
    expect(store.get()).toBe("yg-new-key");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("prints the SDK error code and exits 1", async () => {
    const stderr = capture();
    const code = await main(["evidence", "ev1"], {
      env: ENV,
      stdout: () => undefined,
      stderr: stderr.write,
      fetch: (async () =>
        json({ code: "not_found", message: "nope", trace_id: "t" }, 404)) as typeof fetch,
    });

    expect(code).toBe(1);
    expect(stderr.lines[0]).toBe("not_found: nope");
  });
});
