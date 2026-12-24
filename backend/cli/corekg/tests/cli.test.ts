import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
      namespace_ids: ["spc1", "spc2"],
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

describe("corekg CLI knowledge flow", () => {
  it("creates a forest through /api/forest", async () => {
    const calls: Array<{ url: URL; method?: string | undefined; body: unknown }> = [];
    const stdout = capture();
    const code = await main(["forest", "create", "E2E 知识库", "--description", "acceptance"], {
      env: ENV,
      stdout: stdout.write,
      stderr: () => undefined,
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        calls.push({
          url: input instanceof URL ? input : new URL(String(input)),
          method: init?.method,
          body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
        });
        return json({ id: "f1", name: "E2E 知识库", status: "active" });
      }) as typeof fetch,
    });

    expect(code).toBe(0);
    expect(calls[0]?.url.pathname).toBe("/api/forest");
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.body).toEqual({ name: "E2E 知识库", description: "acceptance" });
    expect(JSON.parse(stdout.lines[0] ?? "")).toEqual({
      id: "f1",
      name: "E2E 知识库",
      status: "active",
    });
  });

  it("uploads a file as multipart to /api/forest/:id/file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "corekg-cli-test-"));
    const path = join(dir, "sample.txt");
    writeFileSync(path, "hello world");
    const calls: Array<{ url: URL; method?: string | undefined; body: unknown }> = [];
    const stdout = capture();
    try {
      const code = await main(["upload", "f1", path, "--mime", "text/plain"], {
        env: ENV,
        stdout: stdout.write,
        stderr: () => undefined,
        fetch: (async (input: string | URL | Request, init?: RequestInit) => {
          calls.push({
            url: input instanceof URL ? input : new URL(String(input)),
            method: init?.method,
            body: init?.body,
          });
          return json({
            items: [{ forest_id: "f1", file_id: "file1", parse_status: "uploaded" }],
            task_id: "task1",
          });
        }) as typeof fetch,
      });

      expect(code).toBe(0);
      expect(calls[0]?.url.pathname).toBe("/api/forest/f1/file");
      expect(calls[0]?.method).toBe("POST");
      const form = calls[0]?.body;
      expect(form).toBeInstanceOf(FormData);
      const file = (form as FormData).get("file");
      expect(file).toBeInstanceOf(File);
      expect((file as File).name).toBe("sample.txt");
      expect((file as File).type).toBe("text/plain");
      expect(await (file as File).text()).toBe("hello world");
      expect(JSON.parse(stdout.lines[0] ?? "")).toMatchObject({ task_id: "task1" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("polls a file status until parsing and indexing finish", async () => {
    const calls: URL[] = [];
    let poll = 0;
    const sleeps: number[] = [];
    const stdout = capture();
    const code = await main(["file", "file1", "--wait", "--interval-ms", "5"], {
      env: ENV,
      stdout: stdout.write,
      stderr: () => undefined,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      fetch: (async (input: string | URL | Request) => {
        const url = input instanceof URL ? input : new URL(String(input));
        calls.push(url);
        poll += 1;
        return poll === 1
          ? json({
              document: { id: "file1", status: "active" },
              version: { parse_status: "parsing", index_status: "pending", status: "active" },
            })
          : json({
              document: { id: "file1", status: "active" },
              version: {
                parse_status: "parsed",
                index_status: "indexed",
                status: "active",
                chunk_count: 3,
              },
            });
      }) as typeof fetch,
    });

    expect(code).toBe(0);
    expect(calls).toHaveLength(2);
    expect(calls.every((url) => url.pathname === "/api/file/file1")).toBe(true);
    expect(sleeps).toEqual([5]);
    expect(JSON.parse(stdout.lines[0] ?? "")).toMatchObject({
      version: { parse_status: "parsed", index_status: "indexed", chunk_count: 3 },
    });
  });

  it("fails when a waited file ends in parse failure", async () => {
    const stdout = capture();
    const stderr = capture();
    const code = await main(["file", "file1", "--wait"], {
      env: ENV,
      stdout: stdout.write,
      stderr: stderr.write,
      sleep: async () => undefined,
      fetch: (async () =>
        json({
          document: { id: "file1", status: "active" },
          version: {
            parse_status: "failed",
            index_status: "pending",
            status: "active",
            parse_error: "bad file",
          },
        })) as typeof fetch,
    });

    expect(code).toBe(1);
    expect(stderr.lines[0]).toContain("bad file");
  });

  it("lists chunks and locates a chunk", async () => {
    const calls: URL[] = [];
    const stdout = capture();
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = input instanceof URL ? input : new URL(String(input));
      calls.push(url);
      return json({
        version_id: "v1",
        items: [{ chunk_id: "c1", content: "hello", page_start: 1, page_end: 1 }],
        next_cursor: null,
      });
    }) as typeof globalThis.fetch;

    const chunksCode = await main(
      ["chunks", "file1", "--version", "v1", "--chunk", "c1", "--cursor", "cur", "--limit", "20"],
      { env: ENV, stdout: stdout.write, stderr: () => undefined, fetch: fetchImpl },
    );
    expect(chunksCode).toBe(0);
    expect(calls[0]?.pathname).toBe("/api/file/file1/chunk");
    expect(calls[0]?.searchParams.get("version_id")).toBe("v1");
    expect(calls[0]?.searchParams.get("chunk_id")).toBe("c1");
    expect(calls[0]?.searchParams.get("cursor")).toBe("cur");
    expect(calls[0]?.searchParams.get("limit")).toBe("20");

    const locateOut = capture();
    const locateCode = await main(["locate", "file1", "c1", "--version", "v1"], {
      env: ENV,
      stdout: locateOut.write,
      stderr: () => undefined,
      fetch: fetchImpl,
    });
    expect(locateCode).toBe(0);
    expect(calls[1]?.pathname).toBe("/api/file/file1/chunk");
    expect(calls[1]?.searchParams.get("chunk_id")).toBe("c1");
    expect(calls[1]?.searchParams.get("version_id")).toBe("v1");
    expect(calls[1]?.searchParams.get("limit")).toBe("1");
    expect(JSON.parse(locateOut.lines[0] ?? "")).toEqual({
      file_id: "file1",
      chunk_id: "c1",
      version_id: "v1",
      location: { chunk_id: "c1", content: "hello", page_start: 1, page_end: 1 },
    });
  });

  it("searches one or more forests and returns passages", async () => {
    const calls: Array<{ url: URL; body: unknown }> = [];
    const stdout = capture();
    const code = await main(
      ["search", "hello", "world", "--forest", "f1", "--forest", "f2", "--top-k", "5", "--mode", "semantic"],
      {
        env: ENV,
        stdout: stdout.write,
        stderr: () => undefined,
        fetch: (async (input: string | URL | Request, init?: RequestInit) => {
          calls.push({
            url: input instanceof URL ? input : new URL(String(input)),
            body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
          });
          return json({ mode: "semantic", degraded: [], took_ms: 2, items: [] });
        }) as typeof fetch,
      },
    );

    expect(code).toBe(0);
    expect(calls[0]?.url.pathname).toBe("/api/search");
    expect(calls[0]?.body).toEqual({
      forest_ids: ["f1", "f2"],
      query: "hello world",
      top_k: 5,
      mode: "semantic",
    });
    expect(JSON.parse(stdout.lines[0] ?? "")).toMatchObject({ mode: "semantic", items: [] });
  });

  it("runs upload, wait, chunks, search and locate as one CLI flow", async () => {
    const dir = mkdtempSync(join(tmpdir(), "corekg-cli-flow-"));
    const path = join(dir, "doc.txt");
    writeFileSync(path, "retrievable content");
    let polls = 0;
    const paths: string[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof URL ? input : new URL(String(input));
      paths.push(`${init?.method ?? "GET"} ${url.pathname}`);
      if (url.pathname === "/api/forest") return json({ id: "f1", name: "flow" });
      if (url.pathname === "/api/forest/f1/file") {
        return json({ items: [{ file_id: "file1" }], task_id: "task1" });
      }
      if (url.pathname === "/api/file/file1" && url.searchParams.has("chunk_id")) {
        return json({ version_id: "v1", items: [{ chunk_id: "c1", content: "retrievable content" }] });
      }
      if (url.pathname === "/api/file/file1/chunk") {
        return json({
          version_id: "v1",
          items: [{ chunk_id: "c1", content: "retrievable content", page_start: 1, page_end: 1 }],
          next_cursor: null,
        });
      }
      if (url.pathname === "/api/file/file1") {
        polls += 1;
        return polls < 2
          ? json({ document: { id: "file1" }, version: { parse_status: "parsing", index_status: "pending" } })
          : json({ document: { id: "file1" }, version: { parse_status: "parsed", index_status: "indexed" } });
      }
      if (url.pathname === "/api/search") {
        return json({
          mode: "semantic",
          degraded: [],
          took_ms: 1,
          items: [{ document_public_id: "file1", content: "retrievable content", evidence: [] }],
        });
      }
      throw new Error(`unexpected path ${url.pathname}`);
    }) as typeof globalThis.fetch;
    const stdout = capture();
    const deps = {
      env: ENV,
      stdout: stdout.write,
      stderr: () => undefined,
      sleep: async () => undefined,
      fetch: fetchImpl,
    };

    try {
      expect(await main(["forest", "create", "flow"], deps)).toBe(0);
      expect(await main(["upload", "f1", path], deps)).toBe(0);
      expect(await main(["file", "file1", "--wait"], deps)).toBe(0);
      expect(await main(["chunks", "file1"], deps)).toBe(0);
      expect(await main(["search", "retrievable", "--forest", "f1"], deps)).toBe(0);
      expect(await main(["locate", "file1", "c1"], deps)).toBe(0);

      expect(paths).toEqual([
        "POST /api/forest",
        "POST /api/forest/f1/file",
        "GET /api/file/file1",
        "GET /api/file/file1",
        "GET /api/file/file1/chunk",
        "POST /api/search",
        "GET /api/file/file1/chunk",
      ]);
      expect(JSON.parse(stdout.lines.at(-1) ?? "")).toEqual({
        file_id: "file1",
        chunk_id: "c1",
        version_id: "v1",
        location: {
          chunk_id: "c1",
          content: "retrievable content",
          page_start: 1,
          page_end: 1,
        },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
