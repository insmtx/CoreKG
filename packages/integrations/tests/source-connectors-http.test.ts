import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  apiSourceConnector,
  businessRecordSourceConnector,
} from "../src/source-connectors/index.js";

let server: Server;
let baseUrl: string;
const calls: Array<{ path: string; auth: string | undefined }> = [];

function listen(handler: RequestListener): Promise<Server> {
  return new Promise((resolve) => {
    const created = createServer(handler);
    created.listen(0, "127.0.0.1", () => resolve(created));
  });
}

beforeAll(async () => {
  server = await listen((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    calls.push({ path: `${url.pathname}${url.search}`, auth: request.headers.authorization });
    response.setHeader("content-type", "application/json");
    if (url.pathname === "/items") {
      const cursor = url.searchParams.get("cursor");
      const items =
        cursor === null
          ? [
              { id: "1", title: "One", body: "first", cursor: 10 },
              { id: "2", title: "Two", body: "second", cursor: 20 },
            ]
          : [{ id: "3", title: "Three", body: "third", cursor: 30 }];
      response.end(JSON.stringify({ data: { items } }));
      return;
    }
    if (url.pathname === "/records") {
      response.end(
        JSON.stringify([
          {
            key: "7",
            name: "Record Seven",
            updated_at: "2026-01-02T03:04:05.000Z",
          },
        ]),
      );
      return;
    }
    if (url.pathname === "/records/7") {
      response.end(JSON.stringify({ payload: "record seven body" }));
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({}));
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.SOURCE_API_TOKEN = "Bearer test-token";
  process.env.SOURCE_RECORD_TOKEN = "Basic dXNlcjpwYXNz";
});

afterEach(() => {
  calls.length = 0;
});

afterAll(async () => {
  delete process.env.SOURCE_API_TOKEN;
  delete process.env.SOURCE_RECORD_TOKEN;
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("api connector", () => {
  const config = () => ({
    base_url: baseUrl,
    list_path: "/items",
    items_path: "data.items",
    id_field: "id",
    title_field: "title",
    content_field: "body",
    cursor_field: "cursor",
    cursor_param: "cursor",
    header_ref: "SOURCE_API_TOKEN",
  });

  it("maps fields, sends the auth header and advances the cursor", async () => {
    apiSourceConnector.validateConfig(config());
    const first = await apiSourceConnector.list({ sourceId: 1, config: config(), cursor: {}, limit: 2 });
    expect(first.items).toEqual([
      { externalId: "1", title: "One", content: "first", revision: "10" },
      { externalId: "2", title: "Two", content: "second", revision: "20" },
    ]);
    expect(first.nextCursor).toEqual({ value: 20 });
    expect(first.exhausted).toBe(false);
    expect(calls[0]).toEqual({ path: "/items", auth: "Bearer test-token" });

    const second = await apiSourceConnector.list({
      sourceId: 1,
      config: config(),
      cursor: first.nextCursor,
      limit: 2,
    });
    expect(second.items.map((item) => item.externalId)).toEqual(["3"]);
    expect(second.exhausted).toBe(true);
    expect(calls[1]).toEqual({ path: "/items?cursor=20", auth: "Bearer test-token" });

    const fetched = await apiSourceConnector.fetch(first.items[0]!);
    expect(fetched.bytes.toString("utf8")).toBe("first");
  });

  it("rejects missing secrets, non-SOURCE refs and non-Bearer/Basic values", () => {
    expect(() =>
      apiSourceConnector.validateConfig({ ...config(), header_ref: "API_TOKEN" }),
    ).toThrow(/header_ref_must_start_with_SOURCE_/);
    expect(() =>
      apiSourceConnector.validateConfig({ ...config(), header_ref: "SOURCE_MISSING" }),
    ).toThrow(/secret_not_configured:SOURCE_MISSING/);
    process.env.SOURCE_API_BAD = "Token abc";
    expect(() =>
      apiSourceConnector.validateConfig({ ...config(), header_ref: "SOURCE_API_BAD" }),
    ).toThrow(/must_be_bearer_or_basic/);
    delete process.env.SOURCE_API_BAD;
  });

  it("never returns the secret value in an error", () => {
    process.env.SOURCE_API_ECHO = "Bearer super-secret-value";
    try {
      apiSourceConnector.validateConfig({ ...config(), header_ref: "SOURCE_API_ECHO", method: "PUT" });
      throw new Error("expected validation to fail");
    } catch (error) {
      expect(String(error)).not.toContain("super-secret-value");
    } finally {
      delete process.env.SOURCE_API_ECHO;
    }
  });
});

describe("business record connector", () => {
  const config = () => ({
    base_url: baseUrl,
    resource_type: "tickets",
    list_path: "/records",
    item_path: "/records/{id}",
    id_field: "key",
    title_field: "name",
    content_field: "payload",
    updated_at_field: "updated_at",
    token_ref: "SOURCE_RECORD_TOKEN",
  });

  it("lists records with revision and resolves the body from the detail path", async () => {
    businessRecordSourceConnector.validateConfig(config());
    const page = await businessRecordSourceConnector.list({
      sourceId: 1,
      config: config(),
      cursor: null,
      limit: 10,
    });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      externalId: "7",
      title: "Record Seven",
      revision: "2026-01-02T03:04:05.000Z",
    });
    expect(page.items[0]!.content).toBeUndefined();
    expect(page.exhausted).toBe(true);
    expect(calls[0]!.auth).toBe("Basic dXNlcjpwYXNz");

    const fetched = await businessRecordSourceConnector.fetch(page.items[0]!);
    expect(fetched.bytes.toString("utf8")).toBe("record seven body");
    expect(calls[1]!.path).toBe("/records/7");
  });
});
