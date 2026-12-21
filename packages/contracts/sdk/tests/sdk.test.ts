import { describe, expect, it } from "vitest";
import type {
  FactListResponse,
  GraphQueryRequest,
  GraphQueryResponse,
} from "@corekg/contracts";
import {
  CoreKgClient,
  SdkError,
  createMcpTools,
  getEvidence,
  listFacts,
  queryGraph,
} from "../src/index.js";

const graphId = "grp000000100";

const request: GraphQueryRequest = {
  start: "ent000000300",
  depth: 2,
};

const response: GraphQueryResponse = {
  nodes: [
    {
      public_id: "ent000000300",
      class: "Person",
      name: "Alice",
      properties: {},
      visibility: "space",
      status: "published",
      confidence: null,
      merged_into: null,
      version: 1,
    },
  ],
  edges: [],
};

interface Call {
  url: URL;
  method: string | undefined;
  body: unknown;
  authorization: string | null;
}

function clientWith(
  reply: (call: Call) => Response,
  options: { insgraphBaseURL?: string } = {},
): { client: CoreKgClient; calls: Call[] } {
  const calls: Call[] = [];
  const client = new CoreKgClient({
    corekgBaseURL: "https://corekg.test",
    insgraphBaseURL: options.insgraphBaseURL ?? "https://insgraph.test",
    apiKey: "yg-key",
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof URL ? input : new URL(String(input));
      const body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
      const call: Call = {
        url,
        method: init?.method,
        body,
        authorization: new Headers(init?.headers).get("authorization"),
      };
      calls.push(call);
      return reply(call);
    }) as typeof fetch,
  });
  return { client, calls };
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("sdk", () => {
  it("round-trips query_graph against insgraph with the HTTP contract", async () => {
    const { client, calls } = clientWith(() => json(response));

    const result = await queryGraph(client, graphId, request);

    expect(result).toEqual(response);
    expect(calls[0]?.url.origin).toBe("https://insgraph.test");
    expect(calls[0]?.url.pathname).toBe("/v3/graphs/grp000000100/query");
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.body).toEqual(request);
    expect(calls[0]?.authorization).toBe("Bearer yg-key");
  });

  it("gets one evidence record from corekg", async () => {
    const evidence = {
      public_id: "ev000000001",
      type: "document_passage",
      page: 2,
      block_id: "block-1",
      content: "hello",
      created_at: "2026-01-01T00:00:00.000Z",
    };
    const { client, calls } = clientWith(() => json(evidence));

    expect(await getEvidence(client, "ev000000001")).toEqual(evidence);
    expect(calls[0]?.url.origin).toBe("https://corekg.test");
    expect(calls[0]?.url.pathname).toBe("/v3/evidences/ev000000001");
    expect(calls[0]?.method).toBe("GET");
  });

  it("lists facts on insgraph as query parameters", async () => {
    const facts: FactListResponse = { items: [], nextCursor: null };
    const { client, calls } = clientWith(() => json(facts));

    await listFacts(client, { namespace_id: "spc000000200", predicate: "employer" });

    expect(calls[0]?.url.origin).toBe("https://insgraph.test");
    expect(calls[0]?.url.pathname).toBe("/v3/facts");
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.url.searchParams.get("namespace_id")).toBe("spc000000200");
    expect(calls[0]?.url.searchParams.get("predicate")).toBe("employer");
  });

  it("refuses to start when a base URL is missing", () => {
    expect(
      () =>
        new CoreKgClient({
          corekgBaseURL: "https://corekg.test",
          insgraphBaseURL: "",
        }),
    ).toThrow("insgraphBaseURL is required");
  });

  it("exposes MCP tools that reuse the same contracts", async () => {
    const tools = createMcpTools();
    expect(tools).toHaveLength(32);

    const { client, calls } = clientWith(() => json(response));
    const graph = tools.find((tool) => tool.name === "query_graph");
    await graph?.handler(client, { graph: graphId, ...request });
    expect(calls[0]?.url.pathname).toBe("/v3/graphs/grp000000100/query");
  });

  it("maps HTTP failures to SdkError without hiding the code", async () => {
    const cases: Array<[number, string]> = [
      [400, "invalid_argument"],
      [401, "unauthenticated"],
      [403, "permission_denied"],
      [404, "not_found"],
      [409, "conflict"],
    ];

    for (const [status, code] of cases) {
      const { client } = clientWith(() =>
        json({ code, message: "nope", trace_id: `trace-${status}` }, status),
      );
      const error = await queryGraph(client, graphId, request).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(SdkError);
      expect(error).toMatchObject({ status, code, traceId: `trace-${status}` });
    }
  });
});
