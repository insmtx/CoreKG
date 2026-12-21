import { describe, expect, it } from "vitest";
import { createWebTools } from "../src/index.js";

function fakeFetch(
  handler: (url: string, init: RequestInit | undefined) => Promise<Response> | Response,
): typeof fetch {
  return ((input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    return Promise.resolve(handler(url, init));
  }) as typeof fetch;
}

describe("web search tool adapter", () => {
  it("calls the configured endpoint with a SOURCE_* secret and filters unsafe results", async () => {
    const requests: Array<{ url: string; init: RequestInit | undefined }> = [];
    const tools = createWebTools({
      env: { SOURCE_SEARCH_KEY: "top-secret-key" },
      fetch: fakeFetch((url, init) => {
        requests.push({ url, init });
        return new Response(
          JSON.stringify({
            results: [
              { title: "Public", url: "https://example.com/doc", snippet: "useful" },
              { title: "Private", url: "http://127.0.0.1/admin", snippet: "blocked" },
              { title: "Second", url: "https://example.org/", content: "alternate snippet" },
              { title: "Third", url: "https://example.net/", snippet: "over limit" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    });

    const result = await tools.search({
      query: "  corekg  ",
      config: {
        endpoint: "https://search.example/v1/search",
        api_key_ref: "SOURCE_SEARCH_KEY",
        max_results: 2,
      },
    });

    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("https://search.example/v1/search");
    expect(requests[0]!.init?.method).toBe("POST");
    expect(requests[0]!.init?.headers).toMatchObject({
      authorization: "Bearer top-secret-key",
    });
    expect(JSON.parse(String(requests[0]!.init?.body))).toEqual({
      query: "corekg",
      max_results: 2,
    });
    expect(result.results).toEqual([
      { title: "Public", url: "https://example.com/doc", snippet: "useful" },
      { title: "Second", url: "https://example.org/", snippet: "alternate snippet" },
    ]);
  });

  it("errors clearly when endpoint or secret ref is not configured", async () => {
    const calls: string[] = [];
    const tools = createWebTools({
      env: {},
      fetch: fakeFetch((url) => {
        calls.push(url);
        return new Response("{}", { status: 200 });
      }),
    });
    await expect(tools.search({ query: "q", config: {} })).rejects.toMatchObject({
      code: "web_search_not_configured",
      status: 400,
    });
    await expect(
      tools.search({
        query: "q",
        config: { endpoint: "https://search.example/search", api_key_ref: "SOURCE_MISSING" },
      }),
    ).rejects.toMatchObject({
      code: "web_search_not_configured",
      status: 400,
      message: "web_search_secret_not_configured",
    });
    expect(calls).toEqual([]);
  });

  it("does not leak the secret in upstream failures", async () => {
    const tools = createWebTools({
      env: { SOURCE_SEARCH_KEY: "super-secret-value" },
      fetch: fakeFetch(() => new Response("upstream error", { status: 503 })),
    });
    await expect(
      tools.search({
        query: "q",
        config: {
          endpoint: "https://search.example/search",
          api_key_ref: "SOURCE_SEARCH_KEY",
        },
      }),
    ).rejects.toMatchObject({
      code: "web_search_failed",
      message: "web_search_upstream_status_503",
    });
    const networkTools = createWebTools({
      env: { SOURCE_SEARCH_KEY: "super-secret-value" },
      fetch: fakeFetch(() => {
        throw new Error("connect failed with super-secret-value");
      }),
    });
    try {
      await networkTools.search({
        query: "q",
        config: {
          endpoint: "https://search.example/search",
          api_key_ref: "SOURCE_SEARCH_KEY",
        },
      });
      throw new Error("expected rejection");
    } catch (error) {
      expect(error).toMatchObject({ code: "web_search_failed", message: "web_search_failed" });
      expect(String((error as Error).message)).not.toContain("super-secret-value");
    }
  });
});

describe("web fetch tool adapter", () => {
  it("rejects non-public http(s) URLs without calling fetch", async () => {
    let calls = 0;
    const tools = createWebTools({
      fetch: fakeFetch(() => {
        calls += 1;
        return new Response("ok", { status: 200 });
      }),
    });
    for (const url of [
      "http://127.0.0.1/x",
      "http://localhost:8080/x",
      "http://10.1.2.3/x",
      "http://172.16.0.1/x",
      "http://192.168.1.1/x",
      "http://169.254.169.254/latest/meta-data",
      "http://metadata.google.internal/computeMetadata/v1",
      "http://[::1]/x",
      "http://[fe80::1]/x",
      "file:///etc/passwd",
      "ftp://example.com/x",
      "http://user:pass@example.com/x",
    ]) {
      await expect(tools.fetch({ url, config: {} }), url).rejects.toMatchObject({
        code: "invalid_argument",
        message: "invalid_url",
      });
    }
    expect(calls).toBe(0);
  });

  it("validates every redirect hop and extracts bounded text", async () => {
    const requests: string[] = [];
    const tools = createWebTools({
      fetch: fakeFetch((url) => {
        requests.push(url);
        if (url === "https://example.com/start") {
          return new Response(null, {
            status: 302,
            headers: { location: "/final" },
          });
        }
        if (url === "https://example.com/final") {
          return new Response(
            "<html><head><title>Hello &amp; World</title></head><body><script>alert(1)</script><p>Body text</p></body></html>",
            { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
          );
        }
        return new Response("not found", { status: 404 });
      }),
    });

    const result = await tools.fetch({ url: "https://example.com/start", config: {} });

    expect(requests).toEqual([
      "https://example.com/start",
      "https://example.com/final",
    ]);
    expect(result).toMatchObject({
      url: "https://example.com/final",
      title: "Hello & World",
      truncated: false,
    });
    expect(result.text).toContain("Body text");
    expect(result.text).not.toContain("alert(1)");
  });

  it("blocks redirects to private or metadata addresses", async () => {
    const requests: string[] = [];
    const tools = createWebTools({
      fetch: fakeFetch((url) => {
        requests.push(url);
        return new Response(null, {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data" },
        });
      }),
    });
    await expect(
      tools.fetch({ url: "https://example.com/start", config: {} }),
    ).rejects.toMatchObject({ code: "invalid_argument", message: "invalid_url" });
    expect(requests).toEqual(["https://example.com/start"]);
  });

  it("stops after too many redirects", async () => {
    const tools = createWebTools({
      fetch: fakeFetch((url) => {
        const next = Number(new URL(url).searchParams.get("n") ?? "0") + 1;
        return new Response(null, {
          status: 302,
          headers: { location: `/loop?n=${next}` },
        });
      }),
    });
    await expect(
      tools.fetch({ url: "https://example.com/loop?n=0", config: {} }),
    ).rejects.toMatchObject({ code: "web_fetch_failed", message: "too_many_redirects" });
  });

  it("enforces byte and character limits", async () => {
    const tools = createWebTools({
      fetch: fakeFetch(
        () =>
          new Response("a".repeat(3000), {
            status: 200,
            headers: { "content-type": "text/plain" },
          }),
      ),
    });
    const result = await tools.fetch({
      url: "https://example.com/big",
      config: { max_bytes: 1024, max_chars: 100 },
    });
    expect(result.truncated).toBe(true);
    expect(result.text).toHaveLength(100);
    expect(result.text).toBe("a".repeat(100));
  });

  it("times out a stalled upstream and rejects unsupported content types", async () => {
    const hanging = createWebTools({
      fetch: ((_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(new DOMException("aborted", "AbortError")),
            { once: true },
          );
        })) as typeof fetch,
    });
    await expect(
      hanging.fetch({
        url: "https://example.com/slow",
        config: { timeout_ms: 1000 },
      }),
    ).rejects.toMatchObject({ code: "web_fetch_timeout", status: 504 });

    const binary = createWebTools({
      fetch: fakeFetch(
        () =>
          new Response("binary", {
            status: 200,
            headers: { "content-type": "application/pdf" },
          }),
      ),
    });
    await expect(
      binary.fetch({ url: "https://example.com/file.pdf", config: {} }),
    ).rejects.toMatchObject({
      code: "web_fetch_failed",
      status: 415,
      message: "web_fetch_unsupported_content_type",
    });
  });
});
