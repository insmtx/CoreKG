import { describe, expect, it } from "vitest";
import { main } from "../src/index.js";

const ENV = {
  COREKG_BASE_URL: "https://corekg.test",
  INSGRAPH_BASE_URL: "https://insgraph.test",
  COREKG_API_KEY: "test-key",
};

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function capture() {
  const lines: string[] = [];
  return { lines, write: (line: string) => lines.push(line) };
}

describe("insgraph CLI", () => {
  it("prints the package version", async () => {
    const stdout = capture();
    expect(await main(["--version"], { stdout: stdout.write, stderr: () => undefined })).toBe(0);
    expect(stdout.lines[0]).toMatch(/^insgraph \d+\.\d+\.\d+/);
  });

  it("queries the graph with a legacy-shaped entity start", async () => {
    const calls: Array<{ url: URL; body: unknown }> = [];
    const stdout = capture();
    const response = { nodes: [], edges: [], projection_lag_ms: 0, truncated: false, trace_id: "t" };
    const code = await main(["graph", "ent1", "--space", "spc1", "--depth", "2"], {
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
    expect(calls[0]?.url.pathname).toBe("/v3/graph/query");
    expect(calls[0]?.body).toEqual({
      space_public_ids: ["spc1"],
      start: { type: "entity", public_id: "ent1" },
      depth: 2,
    });
    expect(JSON.parse(stdout.lines[0] ?? "")).toEqual(response);
  });

  it("lists facts as query parameters", async () => {
    const calls: URL[] = [];
    const response = { items: [], nextCursor: null };
    const stdout = capture();
    const code = await main(["facts", "--space", "spc1", "--predicate", "employer"], {
      env: ENV,
      stdout: stdout.write,
      stderr: () => undefined,
      fetch: (async (input: string | URL | Request) => {
        calls.push(input instanceof URL ? input : new URL(String(input)));
        return json(response);
      }) as typeof fetch,
    });

    expect(code).toBe(0);
    expect(calls[0]?.pathname).toBe("/v3/facts");
    expect(calls[0]?.searchParams.get("space_id")).toBe("spc1");
    expect(calls[0]?.searchParams.get("predicate")).toBe("employer");
    expect(JSON.parse(stdout.lines[0] ?? "")).toEqual(response);
  });
});
