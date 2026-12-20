import { describe, expect, it } from "vitest";
import { AppError } from "@corekg/framework";
import {
  PluginSource,
  QuerySourceRegistry,
  SaasApiSource,
  QUERY_MAX_BYTES,
  QUERY_MAX_ROWS,
  type PluginSourceDeps,
  type QueryExecutionInput,
  type QueryPrincipal,
  type QuerySourceKind,
} from "../src/index.js";

async function captureError(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof AppError) return error;
    throw error;
  }
  throw new Error("expected an AppError");
}

const userPrincipal: QueryPrincipal = { kind: "user", userId: 7, orgId: 3 };
const fullLimits = { maxRows: QUERY_MAX_ROWS, maxBytes: QUERY_MAX_BYTES, timeoutMs: 15_000 };

function baseInput(
  kind: QuerySourceKind,
  ownerKey: string,
  capabilities: Record<string, unknown>,
  overrides: Partial<QueryExecutionInput> = {},
): QueryExecutionInput {
  return {
    orgId: 3,
    namespaceId: 42,
    sourcePublicId: "qs_ext",
    source: { publicId: "qs_ext", sourceKind: kind, ownerKey, capabilities },
    principal: userPrincipal,
    limits: fullLimits,
    ...overrides,
  };
}

function abortError(): Error {
  return Object.assign(new Error("This operation was aborted"), { name: "AbortError" });
}

// ---------------------------------------------------------------------------
// SaasApiSource fakes — fake fetch only, never the real network.
// ---------------------------------------------------------------------------

const SECRET_ENV = { SOURCE_WEATHER_TOKEN: "s3cr3t-tok3n" };
const GOOD_CAPS = {
  endpoint: "https://api.example.com/query",
  method: "GET",
  secret_ref: "SOURCE_WEATHER_TOKEN",
};

interface FetchCall {
  url: string;
  init: RequestInit;
}

function fakeFetch(respond: (init: RequestInit) => Response | Promise<Response>): {
  fetch: typeof fetch;
  calls: FetchCall[];
} {
  const calls: FetchCall[] = [];
  const impl = (async (input: unknown, init?: RequestInit): Promise<Response> => {
    const effective = init ?? {};
    calls.push({ url: String(input), init: effective });
    return respond(effective);
  }) as unknown as typeof fetch;
  return { fetch: impl, calls };
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status });
}

/** Response-like with only .text(): exercises the non-stream fallback path. */
function textResponse(status: number, text: string): Response {
  return { status, body: null, text: async () => text } as unknown as Response;
}

function saasSource(
  respond: (init: RequestInit) => Response | Promise<Response> = () =>
    jsonResponse({ columns: ["a"], rows: [["1"]] }),
  env: Record<string, string | undefined> = SECRET_ENV,
): { source: SaasApiSource; fetcher: ReturnType<typeof fakeFetch> } {
  const fetcher = fakeFetch(respond);
  return { source: new SaasApiSource({ fetch: fetcher.fetch, env }), fetcher };
}

function saasInput(
  caps: Record<string, unknown> = GOOD_CAPS,
  overrides: Partial<QueryExecutionInput> = {},
): QueryExecutionInput {
  return baseInput("saas_api", "saas-1", caps, overrides);
}

const headersOf = (call: FetchCall): Record<string, string> =>
  (call.init.headers ?? {}) as Record<string, string>;

describe("SaasApiSource", () => {
  it("builds GET with q + primitive params, bearer auth, manual redirect and maps direct columns/rows", async () => {
    const { source, fetcher } = saasSource(
      () => jsonResponse({ columns: ["a", "b"], rows: [[1, null], ["x", { k: 1 }]] }),
    );
    const result = await source.execute(
      saasInput({ ...GOOD_CAPS, endpoint: "https://api.example.com/search?fixed=1" }, {
        query: "hello",
        params: ["a", 1, true, null, undefined],
      }),
    );
    expect(fetcher.calls).toHaveLength(1);
    const call = fetcher.calls[0]!;
    const url = new URL(call.url);
    expect(url.origin + url.pathname).toBe("https://api.example.com/search");
    expect(url.searchParams.get("fixed")).toBe("1");
    expect(url.searchParams.getAll("q")).toEqual(["hello"]);
    expect(url.searchParams.getAll("p")).toEqual(["a", "1", "true"]);
    expect(call.init.method).toBe("GET");
    expect(headersOf(call).authorization).toBe("Bearer s3cr3t-tok3n");
    expect(call.init.redirect).toBe("manual");
    expect(call.init.signal).toBeInstanceOf(AbortSignal);
    expect(result.columns).toEqual(["a", "b"]);
    expect(result.rows).toEqual([["1", null], ["x", '{"k":1}']]);
    expect(result.rowCount).toBe(2);
    expect(result.bytesReturned).toBeGreaterThan(0);
    expect(result.truncated).toBe(false);
    expect(JSON.stringify(result)).not.toContain("s3cr3t-tok3n");
  });

  it("skips q when query is absent and keeps existing endpoint params", async () => {
    const { source, fetcher } = saasSource();
    await source.execute(saasInput());
    const url = new URL(fetcher.calls[0]!.url);
    expect(url.searchParams.has("q")).toBe(false);
    expect(url.searchParams.has("p")).toBe(false);
  });

  it("POST sends JSON {query, params, input} with content-type and auth", async () => {
    const { source, fetcher } = saasSource();
    await source.execute(
      saasInput({ ...GOOD_CAPS, method: "POST" }, {
        query: "hi",
        params: [1, "a"],
        input: { region: "us" },
      }),
    );
    const call = fetcher.calls[0]!;
    expect(call.init.method).toBe("POST");
    expect(call.url).toBe("https://api.example.com/query");
    const headers = headersOf(call);
    expect(headers.authorization).toBe("Bearer s3cr3t-tok3n");
    expect(headers["content-type"]).toBe("application/json");
    expect(JSON.parse(String(call.init.body))).toEqual({
      query: "hi",
      params: [1, "a"],
      input: { region: "us" },
    });
  });

  it("maps records of objects with columns from the first record", async () => {
    const { source } = saasSource(() =>
      jsonResponse([
        { id: 1, name: "ann", flag: true, blob: { a: 1 }, miss: null },
        { id: 2 },
      ]),
    );
    const result = await source.execute(saasInput());
    expect(result.columns).toEqual(["id", "name", "flag", "blob", "miss"]);
    expect(result.rows).toEqual([
      ["1", "ann", "true", '{"a":1}', null],
      ["2", null, null, null, null],
    ]);
  });

  it("maps body.items and body.rows wrappers", async () => {
    const items = saasSource(() => jsonResponse({ items: [{ x: "1" }] }));
    expect((await items.source.execute(saasInput())).rows).toEqual([["1"]]);
    const rows = saasSource(() =>
      jsonResponse({ columns: ["a", "b"], rows: [["1", null], ["2", "3"]] }),
    );
    expect((await rows.source.execute(saasInput())).rows).toEqual([
      ["1", null],
      ["2", "3"],
    ]);
  });

  it("uses response_mapping rows_path/columns_path with safe dot traversal", async () => {
    const { source, fetcher } = saasSource(
      () =>
        jsonResponse({
          meta: { cols: ["a", "b"] },
          data: { records: [[1, 2], [3]] },
          items: [{ nope: 1 }],
        }),
    );
    const result = await source.execute(
      saasInput({ ...GOOD_CAPS, response_mapping: { rows_path: "data.records", columns_path: "meta.cols" } }),
    );
    expect(fetcher.calls).toHaveLength(1);
    expect(result.columns).toEqual(["a", "b"]);
    expect(result.rows).toEqual([["1", "2"], ["3", null]]);
  });

  it("rejects rows_path that traverses into non-own/non-object values with invalid_response", async () => {
    const { source } = saasSource(
      () => jsonResponse({ a: "str" }),
    );
    const error = await captureError(() => source.execute(saasInput()));
    expect(error.code).toBe("query_source_invalid_response");
  });

  it("returns shaped empty results for empty record arrays", async () => {
    const { source } = saasSource(() => jsonResponse({ items: [] }));
    const result = await source.execute(saasInput());
    expect(result.columns).toEqual([]);
    expect(result.rows).toEqual([]);
    expect(result.rowCount).toBe(0);
  });

  it("rejects array records without columns and unreadable shapes with 502 invalid_response", async () => {
    for (const body of [[["1"]], { nope: 1 }, "plain text", 42] as const) {
      const { source } = saasSource(() => jsonResponse(body));
      const error = await captureError(() => source.execute(saasInput()));
      expect(error.code).toBe("query_source_invalid_response");
      expect(error.status).toBe(502);
    }
  });

  it.each([
    ["loopback", "http://127.0.0.1:8080/query"],
    ["metadata", "http://169.254.169.254/latest/meta-data"],
    ["credentials", "https://user:***@api.example.com/query"],
    ["non-http", "ftp://api.example.com/query"],
  ])("rejects a %s endpoint with 400 invalid_url before any lookup", async (_label, endpoint) => {
    const { source, fetcher } = saasSource();
    const error = await captureError(() => source.execute(saasInput({ ...GOOD_CAPS, endpoint })));
    expect(error.code).toBe("invalid_url");
    expect(error.status).toBe(400);
    expect(error.message).not.toContain("127.0.0.1");
    expect(fetcher.calls).toHaveLength(0);
  });

  it.each([
    ["missing endpoint", {}],
    ["non-string endpoint", { ...GOOD_CAPS, endpoint: 5 }],
    ["missing secret_ref", { endpoint: "https://api.example.com/query", method: "GET" }],
    ["bad secret_ref", { ...GOOD_CAPS, secret_ref: "API_TOKEN" }],
    ["lowercase secret_ref", { ...GOOD_CAPS, secret_ref: "source_x" }],
    ["bad method", { ...GOOD_CAPS, method: "PUT" }],
    ["timeout too small", { ...GOOD_CAPS, timeout_ms: 50 }],
    ["timeout too big", { ...GOOD_CAPS, timeout_ms: 60_001 }],
    ["timeout fractional", { ...GOOD_CAPS, timeout_ms: 1.5 }],
    ["mapping not object", { ...GOOD_CAPS, response_mapping: "items" }],
    ["mapping array", { ...GOOD_CAPS, response_mapping: [] }],
  ])("rejects %s with 400 invalid_source_capabilities", async (_label, capabilities) => {
    const { source, fetcher } = saasSource();
    const error = await captureError(() => source.execute(saasInput(capabilities)));
    expect(error.code).toBe("invalid_source_capabilities");
    expect(error.status).toBe(400);
    expect(fetcher.calls).toHaveLength(0);
  });

  it("accepts params_schema and pagination capabilities without acting on them (single page v1)", async () => {
    const { source } = saasSource();
    const result = await source.execute(saasInput({ ...GOOD_CAPS, params_schema: {}, pagination: {} }));
    expect(result.rowCount).toBe(1);
  });

  it.each([
    ["missing env value", {}],
    ["empty env value", { SOURCE_WEATHER_TOKEN: "" }],
  ])("maps a %s to 500 query_source_secret_missing without fetching or echoing", async (_label, env) => {
    const { source, fetcher } = saasSource(() => jsonResponse([]), env);
    const error = await captureError(() => source.execute(saasInput()));
    expect(error.code).toBe("query_source_secret_missing");
    expect(error.status).toBe(500);
    expect(error.message).not.toContain("SOURCE_WEATHER_TOKEN");
    expect(fetcher.calls).toHaveLength(0);
  });

  it("maps 3xx to 502 query_source_redirect", async () => {
    const { source } = saasSource(() => new Response("move", { status: 302 }));
    const error = await captureError(() => source.execute(saasInput()));
    expect(error.code).toBe("query_source_redirect");
    expect(error.status).toBe(502);
  });

  it("maps non-2xx to 502 query_source_http_error without the response body", async () => {
    const { source } = saasSource(
      () => new Response(JSON.stringify({ detail: "SECRET-INTERNAL" }), { status: 500 }),
    );
    const error = await captureError(() => source.execute(saasInput()));
    expect(error.code).toBe("query_source_http_error");
    expect(error.status).toBe(502);
    expect(error.message).not.toContain("SECRET-INTERNAL");
  });

  it("maps invalid JSON to 502 query_source_invalid_response", async () => {
    const { source } = saasSource(() => new Response("<html>nope</html>", { status: 200 }));
    const error = await captureError(() => source.execute(saasInput()));
    expect(error.code).toBe("query_source_invalid_response");
    expect(error.status).toBe(502);
  });

  it("caps streamed and text() bodies at min(limits.maxBytes, 5MiB)", async () => {
    const stream = saasSource(
      () => new Response(new TextEncoder().encode("x".repeat(1000))),
    );
    const streamError = await captureError(() =>
      stream.source.execute(
        saasInput(GOOD_CAPS, { limits: { maxRows: QUERY_MAX_ROWS, maxBytes: 64, timeoutMs: 15_000 } }),
      ),
    );
    expect(streamError.code).toBe("query_source_response_too_large");
    expect(streamError.status).toBe(502);

    const textOnly = saasSource(() => textResponse(200, "y".repeat(1000)));
    const textError = await captureError(() =>
      textOnly.source.execute(
        saasInput(GOOD_CAPS, { limits: { maxRows: QUERY_MAX_ROWS, maxBytes: 64, timeoutMs: 15_000 } }),
      ),
    );
    expect(textError.code).toBe("query_source_response_too_large");
  });

  it("reads an accepted stream body through the reader path into a table", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"items":[{"a":1},'));
        controller.enqueue(new TextEncoder().encode('{"a":2}]}'));
        controller.close();
      },
    });
    const { source } = saasSource(() => new Response(stream));
    const result = await source.execute(saasInput());
    expect(result.columns).toEqual(["a"]);
    expect(result.rows).toEqual([["1"], ["2"]]);
  });

  it("aborts at min(limits.timeoutMs, capability timeout_ms) as query_timeout 504", async () => {
    const hanging = async (init: RequestInit): Promise<Response> => {
      const signal = init.signal;
      if (signal?.aborted === true) throw abortError();
      await new Promise<void>((resolve) => {
        signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      throw abortError();
    };
    const { source } = saasSource(hanging);
    const error = await captureError(() =>
      source.execute(saasInput({ ...GOOD_CAPS, timeout_ms: 100 })),
    );
    expect(error.code).toBe("query_timeout");
    expect(error.status).toBe(504);
  });

  it("honours an already-aborted caller signal with query_timeout 504", async () => {
    const controller = new AbortController();
    controller.abort();
    const { source } = saasSource(async (init) => {
      if (init.signal?.aborted === true) throw abortError();
      return jsonResponse([]);
    });
    const error = await captureError(() => source.execute(saasInput(GOOD_CAPS, { signal: controller.signal })));
    expect(error.code).toBe("query_timeout");
    expect(error.status).toBe(504);
  });

  it("wraps network failures as 502 query_source_request_failed without the cause", async () => {
    const { source } = saasSource(async () => {
      throw new Error("connect ECONNREFUSED SECRET-CAUSE");
    });
    const error = await captureError(() => source.execute(saasInput()));
    expect(error.code).toBe("query_source_request_failed");
    expect(error.status).toBe(502);
    expect(error.message).not.toContain("SECRET-CAUSE");
    expect(error.message).not.toContain("api.example.com");
  });

  it("rejects non-primitive GET params with 400 invalid_params before fetching", async () => {
    for (const params of [[{ a: 1 }], [["nested"]], [() => 1]] as unknown[][]) {
      const { source, fetcher } = saasSource();
      const error = await captureError(() => source.execute(saasInput(GOOD_CAPS, { params })));
      expect(error.code).toBe("invalid_params");
      expect(error.status).toBe(400);
      expect(fetcher.calls).toHaveLength(0);
    }
  });

  it("truncates rows by limits.maxRows (bytes are guarded upstream by the read cap)", async () => {
    const { source } = saasSource(() =>
      jsonResponse({ columns: ["id"], rows: [["1"], ["2"], ["3"]] }),
    );
    const byRows = await source.execute(
      saasInput(GOOD_CAPS, { limits: { maxRows: 2, maxBytes: QUERY_MAX_BYTES, timeoutMs: 15_000 } }),
    );
    expect(byRows.rows).toEqual([["1"], ["2"]]);
    expect(byRows.rowCount).toBe(2);
    expect(byRows.truncated).toBe(true);
    expect(byRows.bytesReturned).toBeGreaterThan(0);
  });

  it("describes a static descriptor", async () => {
    const { source } = saasSource();
    const descriptor = await source.describe({ orgId: 3, namespaceId: 42, sourcePublicId: "qs_ext" });
    expect(descriptor.kind).toBe("saas_api");
    expect(descriptor.sourcePublicId).toBe("qs_ext");
    expect(descriptor.capabilities).toEqual({});
    expect(descriptor.limits).toEqual({ maxRows: QUERY_MAX_ROWS, maxBytes: QUERY_MAX_BYTES, timeoutMs: 15_000 });
  });

  it("defaults to process.env-backed secrets when constructed without deps", async () => {
    // Machine state guard: the missing-secret path must not depend on the
    // runner already exporting this var, and it must never reach fetch.
    const saved = process.env["SOURCE_WEATHER_TOKEN"];
    delete process.env["SOURCE_WEATHER_TOKEN"];
    // Tripwire: the default global fetch must never actually be reached.
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (() => {
      throw new Error("network must not be used");
    }) as typeof fetch;
    try {
      const source = new SaasApiSource();
      expect(source.kind).toBe("saas_api");
      const error = await captureError(() => source.execute(saasInput(GOOD_CAPS)));
      expect(error.code).toBe("query_source_secret_missing");
      expect(error.status).toBe(500);
    } finally {
      globalThis.fetch = originalFetch;
      if (saved === undefined) {
        delete process.env["SOURCE_WEATHER_TOKEN"];
      } else {
        process.env["SOURCE_WEATHER_TOKEN"] = saved;
      }
    }
  });
});

// ---------------------------------------------------------------------------
// PluginSource fakes
// ---------------------------------------------------------------------------

type DirectoryPort = PluginSourceDeps["directory"];
type InvokerPort = PluginSourceDeps["invoker"];
type InvokeCall = Parameters<InvokerPort["invoke"]>[0];
type DirectoryEntry = NonNullable<Awaited<ReturnType<DirectoryPort["findActive"]>>>;
type Declaration = Awaited<ReturnType<DirectoryPort["listQuerySources"]>>[number];

function activeEntry(
  name = "weather.get",
  capability: Record<string, unknown> = { name, input_schema: {} },
): DirectoryEntry {
  return {
    pluginKey: "acme-tools",
    pluginVersion: "1.2.0",
    endpoint: "https://plugins.example.com/acme",
    capabilities: { query_source: { [name]: capability } },
  };
}

/** Mirrors PluginServiceDirectory: schema-valid declarations with matching key/name. */
function fakeDirectory(
  entry: DirectoryEntry | undefined,
): { directory: DirectoryPort; calls: Array<{ orgId: number; namespaceId: number; pluginKey: string }> } {
  const calls: Array<{ orgId: number; namespaceId: number; pluginKey: string }> = [];
  return {
    calls,
    directory: {
      async findActive(input) {
        calls.push(input);
        return entry;
      },
      async listQuerySources(): Promise<Declaration[]> {
        if (entry === undefined) {
          return [];
        }
        const declared = entry.capabilities["query_source"];
        if (typeof declared !== "object" || declared === null || Array.isArray(declared)) {
          return [];
        }
        const out: Declaration[] = [];
        for (const [name, cap] of Object.entries(declared)) {
          const valid =
            typeof cap === "object" &&
            cap !== null &&
            (cap as { name?: unknown }).name === name &&
            typeof (cap as { input_schema?: unknown }).input_schema === "object" &&
            (cap as { input_schema?: unknown }).input_schema !== null;
          if (valid) {
            out.push({
              pluginKey: entry.pluginKey,
              pluginVersion: entry.pluginVersion,
              endpoint: entry.endpoint,
              capability: cap as Declaration["capability"],
            });
          }
        }
        return out;
      },
    },
  };
}

function fakeInvoker(
  respond: (call: InvokeCall) => Awaited<ReturnType<InvokerPort["invoke"]>> | Error,
): { invoker: InvokerPort; calls: InvokeCall[] } {
  const calls: InvokeCall[] = [];
  return {
    calls,
    invoker: {
      async invoke(input) {
        calls.push(input);
        const outcome = respond(input);
        if (outcome instanceof Error) throw outcome;
        return outcome;
      },
    },
  };
}

function pluginSource(
  options: {
    entry?: Awaited<ReturnType<DirectoryPort["findActive"]>> | null;
    respond?: (call: InvokeCall) => Awaited<ReturnType<InvokerPort["invoke"]>> | Error;
  } = {},
): { source: PluginSource; directory: ReturnType<typeof fakeDirectory>; invoker: ReturnType<typeof fakeInvoker> } {
  const directory = fakeDirectory("entry" in options ? options.entry ?? undefined : activeEntry());
  const invoker = fakeInvoker(
    options.respond ?? (() => ({ status: 200, body: { columns: ["a"], rows: [["1"]] }, elapsedMs: 4 })),
  );
  return { source: new PluginSource({ directory: directory.directory, invoker: invoker.invoker }), directory, invoker };
}

const pluginCaps = { source_name: "weather.get" };

function pluginInput(
  capabilities: Record<string, unknown> = pluginCaps,
  overrides: Partial<QueryExecutionInput> = {},
  ownerKey = "acme-tools",
): QueryExecutionInput {
  return baseInput("plugin", ownerKey, capabilities, overrides);
}

describe("PluginSource", () => {
  it("finds the active service, parses the capability and invokes with the default path and min-clamped limits", async () => {
    const { source, directory, invoker } = pluginSource({
      respond: () => ({ status: 200, body: [{ id: 1, ok: true }], elapsedMs: 7 }),
    });
    const result = await source.execute(
      pluginInput({ source_name: "weather.get" }, { query: "oslo", params: [1], input: { day: "today" } }),
    );
    expect(directory.calls).toEqual([{ orgId: 3, namespaceId: 42, pluginKey: "acme-tools" }]);
    expect(invoker.calls).toHaveLength(1);
    expect(invoker.calls[0]).toEqual({
      orgId: 3,
      namespaceId: 42,
      pluginKey: "acme-tools",
      path: "/query",
      body: { query: "oslo", params: [1], input: { day: "today" } },
      timeoutMs: 15_000,
      maxBytes: QUERY_MAX_BYTES,
    });
    expect(result.columns).toEqual(["id", "ok"]);
    expect(result.rows).toEqual([["1", "true"]]);
    expect(result.rowCount).toBe(1);
  });

  it("min-clamps timeoutMs/maxBytes against capability limits", async () => {
    const { source, invoker } = pluginSource({
      entry: activeEntry("weather.get", {
        name: "weather.get",
        input_schema: {},
        limits: { timeout_ms: 5_000, max_bytes: 4_000 },
      }),
      respond: () => ({ status: 200, body: { items: [] }, elapsedMs: 1 }),
    });
    await source.execute(pluginInput());
    expect(invoker.calls[0]).toMatchObject({ timeoutMs: 5_000, maxBytes: 4_000 });
  });

  it("never lets capability limits raise the caller limits", async () => {
    const { source, invoker } = pluginSource({
      entry: activeEntry("weather.get", {
        name: "weather.get",
        input_schema: {},
        limits: { timeout_ms: 120_000, max_bytes: 10_485_760 },
      }),
    });
    await source.execute(
      pluginInput(pluginCaps, { limits: { maxRows: QUERY_MAX_ROWS, maxBytes: 1_000, timeoutMs: 2_000 } }),
    );
    expect(invoker.calls[0]).toMatchObject({ timeoutMs: 2_000, maxBytes: 1_000 });
  });

  it("uses only the active plugin's declaration when another plugin shares the source name", async () => {
    const listCalls: Array<{ orgId: number; namespaceId: number }> = [];
    const entry = activeEntry("weather.get", {
      name: "weather.get",
      input_schema: {},
      limits: { timeout_ms: 4_000, max_bytes: 3_000 },
    });
    const directory: DirectoryPort = {
      async findActive() {
        return entry;
      },
      async listQuerySources(input) {
        listCalls.push(input);
        // Decoy first so a lookup that ignores pluginKey would take it.
        return [
          {
            pluginKey: "zeta-tools",
            pluginVersion: "9.9.9",
            endpoint: "https://plugins.example.com/zeta",
            capability: { name: "weather.get", input_schema: {}, limits: { timeout_ms: 700, max_bytes: 800 } },
          },
          {
            pluginKey: "acme-tools",
            pluginVersion: "1.2.0",
            endpoint: entry.endpoint,
            capability: { name: "weather.get", input_schema: {}, limits: { timeout_ms: 4_000, max_bytes: 3_000 } },
          },
        ];
      },
    };
    const invoker = fakeInvoker(() => ({ status: 200, body: [], elapsedMs: 1 }));
    const source = new PluginSource({ directory, invoker: invoker.invoker });
    await source.execute(pluginInput());
    expect(listCalls).toEqual([{ orgId: 3, namespaceId: 42 }]);
    expect(invoker.calls[0]).toMatchObject({
      pluginKey: "acme-tools",
      timeoutMs: 4_000,
      maxBytes: 3_000,
    });
  });

  it("uses a custom safe path from capabilities", async () => {
    const { source, invoker } = pluginSource();
    await source.execute(pluginInput({ source_name: "weather.get", path: "/v2/ask" }));
    expect(invoker.calls[0]!.path).toBe("/v2/ask");
  });

  it("trims the owner plugin key", async () => {
    const { source, directory } = pluginSource();
    await source.execute(pluginInput(pluginCaps, {}, "  acme-tools  "));
    expect(directory.calls[0]!.pluginKey).toBe("  acme-tools  ".trim());
  });

  it.each([
    ["blank ownerKey", pluginCaps, "   "],
    ["missing source_name", {}, "acme-tools"],
    ["non-string source_name", { source_name: 5 }, "acme-tools"],
    ["bad source_name pattern", { source_name: "9bad name!" }, "acme-tools"],
    ["path without slash", { ...pluginCaps, path: "query" }, "acme-tools"],
    ["protocol-relative path", { ...pluginCaps, path: "//evil" }, "acme-tools"],
    ["backslash path", { ...pluginCaps, path: "/a\\b" }, "acme-tools"],
    ["control-char path", { ...pluginCaps, path: "/a\u0001b" }, "acme-tools"],
    ["overlong path", { ...pluginCaps, path: `/${"p".repeat(600)}` }, "acme-tools"],
  ])("rejects %s with 400 invalid_source_capabilities", async (_label, caps, ownerKey) => {
    const { source, directory, invoker } = pluginSource();
    const error = await captureError(() => source.execute(pluginInput(caps, {}, ownerKey)));
    expect(error.code).toBe("invalid_source_capabilities");
    expect(error.status).toBe(400);
    expect(directory.calls).toHaveLength(0);
    expect(invoker.calls).toHaveLength(0);
  });

  it("maps a missing/inactive service to 404 plugin_service_not_found without invoking", async () => {
    for (const entry of [undefined, null]) {
      const { source, invoker } = pluginSource({ entry: entry ?? undefined });
      const error = await captureError(() => source.execute(pluginInput()));
      expect(error.code).toBe("plugin_service_not_found");
      expect(error.status).toBe(404);
      expect(invoker.calls).toHaveLength(0);
    }
  });

  it.each([
    ["no query_source capabilities", {}],
    ["non-object query_source block", { query_source: "x" }],
    ["other source names", { query_source: { "other.src": { name: "other.src", input_schema: {} } } }],
    ["schema-invalid capability", { query_source: { "weather.get": { name: "weather.get" } } }],
    ["capability key/name mismatch", { query_source: { "weather.get": { name: "other", input_schema: {} } } }],
  ])("maps %s to 404 plugin_query_source_not_found", async (_label, capabilities) => {
    const { source, invoker } = pluginSource({
      entry: {
        pluginKey: "acme-tools",
        pluginVersion: "1.0.0",
        endpoint: "https://plugins.example.com/acme",
        capabilities,
      },
    });
    const error = await captureError(() => source.execute(pluginInput()));
    expect(error.code).toBe("plugin_query_source_not_found");
    expect(error.status).toBe(404);
    expect(invoker.calls).toHaveLength(0);
  });

  it("maps non-2xx invoke responses to 502 plugin_query_failed without the body", async () => {
    const { source } = pluginSource({
      respond: () => ({ status: 503, body: { detail: "SECRET-PLUGIN" }, elapsedMs: 2 }),
    });
    const error = await captureError(() => source.execute(pluginInput()));
    expect(error.code).toBe("plugin_query_failed");
    expect(error.status).toBe(502);
    expect(error.message).not.toContain("SECRET-PLUGIN");
  });

  it("maps unparseable JSON values to 502 invalid_plugin_response", async () => {
    for (const body of ["plain text", 42, { nope: 1 }]) {
      const { source } = pluginSource({ respond: () => ({ status: 200, body, elapsedMs: 1 }) });
      const error = await captureError(() => source.execute(pluginInput()));
      expect(error.code).toBe("invalid_plugin_response");
      expect(error.status).toBe(502);
    }
  });

  it("maps array-of-arrays bodies with body.columns and shapes empty results", async () => {
    const { source } = pluginSource({
      respond: () => ({ status: 200, body: { columns: ["a", "b"], rows: [[1, null]] }, elapsedMs: 1 }),
    });
    const result = await source.execute(pluginInput());
    expect(result.columns).toEqual(["a", "b"]);
    expect(result.rows).toEqual([["1", null]]);

    const empty = pluginSource({ respond: () => ({ status: 200, body: [], elapsedMs: 1 }) });
    const shaped = await empty.source.execute(pluginInput());
    expect(shaped.columns).toEqual([]);
    expect(shaped.rows).toEqual([]);
  });

  it.each([
    ["plugin_timeout", 504],
    ["plugin_response_too_large", 502],
    ["plugin_redirect", 502],
    ["plugin_disabled", 409],
    ["plugin_callback_secret_missing", 500],
  ] as const)("passes invoker AppError %s through unchanged", async (code, status) => {
    const { source } = pluginSource({ respond: () => new AppError(code, status, code) });
    const error = await captureError(() => source.execute(pluginInput()));
    expect(error.code).toBe(code);
    expect(error.status).toBe(status);
  });

  it("truncates rows by maxRows and bytes by the effective maxBytes", async () => {
    const { source } = pluginSource({
      entry: activeEntry("weather.get", {
        name: "weather.get",
        input_schema: {},
        limits: { max_bytes: 700 },
      }),
      respond: () => ({
        status: 200,
        body: { columns: ["id", "blob"], rows: [["1", "y".repeat(400)], ["2", "z".repeat(400)]] },
        elapsedMs: 1,
      }),
    });
    const byRows = await source.execute(
      pluginInput(pluginCaps, { limits: { maxRows: 1, maxBytes: QUERY_MAX_BYTES, timeoutMs: 15_000 } }),
    );
    expect(byRows.rows).toHaveLength(1);
    expect(byRows.truncated).toBe(true);

    const byBytes = await source.execute(pluginInput());
    expect(byBytes.rows).toHaveLength(1);
    expect(byBytes.truncated).toBe(true);
    expect(byBytes.bytesReturned).toBeLessThanOrEqual(700);
  });

  it("describes a static descriptor", async () => {
    const { source } = pluginSource();
    const descriptor = await source.describe({ orgId: 3, namespaceId: 42, sourcePublicId: "qs_ext" });
    expect(descriptor.kind).toBe("plugin");
    expect(descriptor.displayName).toBe("Plugin query");
    expect(descriptor.capabilities).toEqual({});
    expect(descriptor.limits).toEqual({ maxRows: QUERY_MAX_ROWS, maxBytes: QUERY_MAX_BYTES, timeoutMs: 15_000 });
  });
});

describe("registry seam", () => {
  it("resolves saas_api and plugin adapters side by side", () => {
    const saas = new SaasApiSource({ fetch: fakeFetch(() => jsonResponse([])).fetch, env: SECRET_ENV });
    const { source: plugin } = pluginSource();
    const registry = new QuerySourceRegistry();
    registry.register(saas);
    registry.register(plugin);
    expect(registry.resolve("saas_api")).toBe(saas);
    expect(registry.resolve("plugin")).toBe(plugin);
  });
});
