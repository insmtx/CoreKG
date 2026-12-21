import { afterEach, describe, expect, it, vi } from "vitest";
import { assertPublicHttpUrl } from "@corekg/framework";
import {
  createSourceConnectors,
  fetchPublicUrl,
  manualSourceConnector,
  webSourceConnector,
} from "../src/source-connectors/index.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("url safety", () => {
  it("rejects loopback, private, link-local and metadata hosts", () => {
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
      "http://user:pass@example.com/x",
    ]) {
      expect(() => assertPublicHttpUrl(url), url).toThrow(/invalid_url/);
    }
  });

  it("accepts a public http(s) url", () => {
    expect(assertPublicHttpUrl("https://example.com/docs").host).toBe("example.com");
  });
});

describe("web source connector", () => {
  it("validates depth and the target url", () => {
    expect(() => webSourceConnector.validateConfig({ url: "http://127.0.0.1/" })).toThrow(
      /invalid_url/,
    );
    expect(() =>
      webSourceConnector.validateConfig({ url: "https://example.com", max_depth: 2 }),
    ).toThrow(/max_depth/);
    expect(() =>
      webSourceConnector.validateConfig({ url: "https://example.com", max_depth: 1 }),
    ).not.toThrow();
  });

  it("revalidates every redirect hop and stops before a private target", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls.push(url);
        return new Response(null, {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data" },
        });
      }),
    );
    await expect(fetchPublicUrl("https://example.com/start")).rejects.toThrow(/invalid_url/);
    expect(calls).toEqual(["https://example.com/start"]);
  });

  it("follows a public redirect up to the limit", async () => {
    let hop = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        hop += 1;
        if (hop === 1) {
          return new Response(null, {
            status: 302,
            headers: { location: "https://example.com/final" },
          });
        }
        return new Response("hello", { headers: { "content-type": "text/plain; charset=utf-8" } });
      }),
    );
    const page = await fetchPublicUrl("https://example.com/start");
    expect(page.bytes.toString("utf8")).toBe("hello");
    expect(page.mime).toBe("text/plain");
  });

  it("lists the page and same-origin links, dropping private anchors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          `<a href="/a">A</a><a href="http://127.0.0.1/secret">S</a><a href="https://other.test/x">X</a>`,
          { headers: { "content-type": "text/html" } },
        ),
      ),
    );
    const page = await webSourceConnector.list({
      sourceId: 1,
      config: { url: "https://example.com/", max_depth: 1 },
      cursor: null,
      limit: 10,
    });
    expect(page.items.map((item) => item.externalId)).toEqual([
      "https://example.com/",
      "https://example.com/a",
    ]);
    expect(page.exhausted).toBe(true);
  });
});

describe("connector registry", () => {
  it("ships file, manual and web connectors", async () => {
    const connectors = createSourceConnectors();
    expect([...connectors.keys()].sort()).toEqual([
      "api",
      "business_record",
      "confluence",
      "database",
      "file",
      "gmail",
      "google_drive",
      "manual",
      "slack",
      "web",
    ]);
    await expect(
      manualSourceConnector.list({
        sourceId: 1,
        config: { content: "hello", title: "Note" },
        cursor: null,
        limit: 10,
      }),
    ).resolves.toMatchObject({ items: [{ externalId: "manual", title: "Note" }] });
  });
});
