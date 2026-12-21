import { afterEach, describe, expect, it } from "vitest";
import {
  createConfluenceSourceConnector,
  createGmailSourceConnector,
  createGoogleDriveSourceConnector,
  createSlackSourceConnector,
  type SourceTransport,
} from "../src/source-connectors/index.js";

interface Call {
  url: URL;
  method: string;
  headers: Headers;
}

function transportOf(
  handler: (url: URL, init: RequestInit) => Response | Promise<Response>,
): { transport: SourceTransport; calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    transport: async (url, init) => {
      const parsed = new URL(url);
      calls.push({
        url: parsed,
        method: init.method ?? "GET",
        headers: new Headers(init.headers),
      });
      return handler(parsed, init);
    },
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

afterEach(() => {
  delete process.env.SOURCE_CONFLUENCE_TEST_TOKEN;
  delete process.env.SOURCE_DRIVE_TEST_TOKEN;
  delete process.env.SOURCE_GMAIL_TEST_TOKEN;
  delete process.env.SOURCE_SLACK_TEST_TOKEN;
  delete process.env.SOURCE_GMAIL_SYNC_TOKEN;
});

describe("confluence connector", () => {
  const config = {
    base_url: "https://confluence.example.test/wiki",
    token_ref: "SOURCE_CONFLUENCE_TEST_TOKEN",
    email: "bot@example.test",
    space_key: "ENG",
  };

  it("pulls expanded pages, strips HTML and advances start plus incremental cursor", async () => {
    process.env.SOURCE_CONFLUENCE_TEST_TOKEN = "api-token";
    const { transport, calls } = transportOf((url) => {
      if (url.searchParams.get("cql")?.includes("lastmodified >=") === true) {
        return json({ results: [] });
      }
      const start = url.searchParams.get("start");
      if (start === "0") {
        return json({
          results: [
            {
              id: "101",
              title: "Runbook",
              version: { number: 3, when: "2026-01-02T03:04:05.000Z" },
              body: { storage: { value: "<h1>Runbook</h1><p>Restart &amp; wait</p>" } },
            },
          ],
          _links: { next: "/rest/api/content/search?start=1" },
        });
      }
      if (start === "1") {
        return json({
          results: [
            {
              id: "102",
              title: "Second",
              version: { number: 1, when: "2026-01-03T03:04:05.000Z" },
              body: { storage: { value: "<p>Two</p>" } },
            },
          ],
        });
      }
      return json({ results: [] });
    });
    const connector = createConfluenceSourceConnector(transport);
    connector.validateConfig(config);
    const first = await connector.list({
      sourceId: 1,
      config,
      cursor: null,
      limit: 1,
    });
    expect(first.items).toEqual([
      {
        externalId: "101",
        title: "Runbook",
        mimeType: "text/plain",
        revision: "2026-01-02T03:04:05.000Z",
        content: "Runbook\nRestart & wait",
      },
    ]);
    expect(first.exhausted).toBe(false);
    expect(first.nextCursor).toEqual({
      start: 1,
      max: "2026-01-02T03:04:05.000Z",
    });
    expect(calls[0]!.url.pathname).toBe("/wiki/rest/api/content/search");
    expect(calls[0]!.url.searchParams.get("cql")).toContain('space = "ENG"');
    expect(calls[0]!.headers.get("authorization")).toBe(
      `Basic ${Buffer.from("bot@example.test:api-token").toString("base64")}`,
    );

    const second = await connector.list({
      sourceId: 1,
      config,
      cursor: first.nextCursor,
      limit: 1,
    });
    expect(second.items.map((item) => item.externalId)).toEqual(["102"]);
    expect(second.exhausted).toBe(false);
    expect(second.nextCursor).toEqual({
      start: 2,
      max: "2026-01-03T03:04:05.000Z",
    });

    const third = await connector.list({
      sourceId: 1,
      config,
      cursor: second.nextCursor,
      limit: 1,
    });
    expect(third.items).toEqual([]);
    expect(third.exhausted).toBe(true);
    expect(third.nextCursor).toEqual({ since: "2026-01-03T03:04:05.000Z" });

    const incremental = await connector.list({
      sourceId: 1,
      config,
      cursor: third.nextCursor,
      limit: 1,
    });
    expect(incremental.items).toEqual([]);
    expect(incremental.exhausted).toBe(true);
    expect(incremental.nextCursor).toEqual({ since: "2026-01-03T03:04:05.000Z" });
    expect(calls.at(-1)!.url.searchParams.get("cql")).toContain(
      'lastmodified >= "2026-01-03T03:04:05.000Z"',
    );

    const fetched = await connector.fetch({ ...first.items[0]!, content: "body" });
    expect(fetched.bytes.toString("utf8")).toBe("body");
    expect(fetched.mime).toBe("text/plain");
  });

  it("validates secret refs and reports upstream errors", async () => {
    expect(() =>
      createConfluenceSourceConnector().validateConfig({
        ...config,
        token_ref: "CONFLUENCE_API_TOKEN",
      }),
    ).toThrow(/token_ref_must_start_with_SOURCE_/);
    expect(() => createConfluenceSourceConnector().validateConfig(config)).toThrow(
      /secret_not_configured:SOURCE_CONFLUENCE_TEST_TOKEN/,
    );
    process.env.SOURCE_CONFLUENCE_TEST_TOKEN = "api-token";
    const { transport } = transportOf(() => json({ message: "down" }, 503));
    await expect(
      createConfluenceSourceConnector(transport).list({
        sourceId: 1,
        config,
        cursor: null,
        limit: 10,
      }),
    ).rejects.toMatchObject({ code: "source_fetch_failed", message: "upstream_status_503" });
  });
});

describe("google drive connector", () => {
  const config = {
    token_ref: "SOURCE_DRIVE_TEST_TOKEN",
    folder_id: "folder-1",
    export_mime_type: "text/markdown",
  };

  it("pages with pageToken, exports Google Docs and downloads text files", async () => {
    process.env.SOURCE_DRIVE_TEST_TOKEN = "drive-access-token";
    const { transport, calls } = transportOf((url) => {
      if (url.pathname === "/drive/v3/files") {
        if (url.searchParams.get("pageToken") === "next-page") {
          return json({
            files: [
              {
                id: "txt1",
                name: "notes.txt",
                mimeType: "text/plain",
                modifiedTime: "2026-02-02T00:00:00.000Z",
                version: "2",
              },
            ],
          });
        }
        return json({
          nextPageToken: "next-page",
          files: [
            {
              id: "doc1",
              name: "Spec",
              mimeType: "application/vnd.google-apps.document",
              modifiedTime: "2026-02-01T00:00:00.000Z",
              version: "7",
            },
          ],
        });
      }
      if (url.pathname === "/drive/v3/files/doc1/export") {
        return new Response("# Exported", {
          headers: { "content-type": "text/markdown; charset=utf-8" },
        });
      }
      if (url.pathname === "/drive/v3/files/txt1") {
        return new Response("plain notes", {
          headers: { "content-type": "text/plain" },
        });
      }
      return json({}, 404);
    });
    const connector = createGoogleDriveSourceConnector(transport);
    connector.validateConfig(config);
    const first = await connector.list({
      sourceId: 1,
      config,
      cursor: { since: "2026-01-01T00:00:00.000Z" },
      limit: 1,
    });
    expect(first.items.map((item) => item.externalId)).toEqual(["doc1"]);
    expect(first.exhausted).toBe(false);
    expect(calls[0]!.url.searchParams.get("q")).toContain("modifiedTime > '2026-01-01T00:00:00.000Z'");
    expect(calls[0]!.url.searchParams.get("q")).toContain("'folder-1' in parents");
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer drive-access-token");

    const second = await connector.list({
      sourceId: 1,
      config,
      cursor: first.nextCursor,
      limit: 1,
    });
    expect(second.items.map((item) => item.externalId)).toEqual(["txt1"]);
    expect(second.exhausted).toBe(true);
    expect(second.nextCursor).toEqual({ since: "2026-02-02T00:00:00.000Z" });
    expect(calls[1]!.url.searchParams.get("pageToken")).toBe("next-page");

    const docFetch = await connector.fetch(first.items[0]!);
    expect(docFetch.bytes.toString("utf8")).toBe("# Exported");
    expect(docFetch.mime).toBe("text/markdown");
    expect(calls.at(-1)!.url.searchParams.get("mimeType")).toBe("text/markdown");

    const textFetch = await connector.fetch(second.items[0]!);
    expect(textFetch.bytes.toString("utf8")).toBe("plain notes");
    expect(textFetch.mime).toBe("text/plain");
  });

  it("requires SOURCE_* token refs, rejects bad export types and reports upstream errors", async () => {
    expect(() =>
      createGoogleDriveSourceConnector().validateConfig({
        ...config,
        token_ref: "GOOGLE_TOKEN",
      }),
    ).toThrow(/token_ref_must_start_with_SOURCE_/);
    expect(() =>
      createGoogleDriveSourceConnector().validateConfig(config),
    ).toThrow(/secret_not_configured:SOURCE_DRIVE_TEST_TOKEN/);
    process.env.SOURCE_DRIVE_TEST_TOKEN = "drive-access-token";
    expect(() =>
      createGoogleDriveSourceConnector().validateConfig({
        ...config,
        export_mime_type: "application/pdf",
      }),
    ).toThrow(/export_mime_type/);
    const { transport } = transportOf(() => json({ message: "rate limited" }, 429));
    await expect(
      createGoogleDriveSourceConnector(transport).list({
        sourceId: 1,
        config,
        cursor: null,
        limit: 10,
      }),
    ).rejects.toMatchObject({ code: "source_fetch_failed", message: "upstream_status_429" });
  });
});

describe("gmail connector", () => {
  const config = { token_ref: "SOURCE_GMAIL_TEST_TOKEN", query: "is:unread" };

  it("pages message ids, returns the profile historyId cursor and resolves headers plus body on fetch", async () => {
    process.env.SOURCE_GMAIL_TEST_TOKEN = "gmail-access-token";
    const { transport, calls } = transportOf((url) => {
      if (url.pathname.endsWith("/profile")) {
        return json({ emailAddress: "bot@example.test", historyId: "500" });
      }
      if (url.pathname.endsWith("/messages") && url.searchParams.get("pageToken") === null) {
        return json({
          messages: [
            { id: "m1", threadId: "t1" },
            { id: "m2", threadId: "t1" },
          ],
          nextPageToken: "page-2",
        });
      }
      if (url.pathname.endsWith("/messages") && url.searchParams.get("pageToken") === "page-2") {
        return json({ messages: [{ id: "m3", threadId: "t2" }] });
      }
      if (url.pathname.endsWith("/messages/m1")) {
        return json({
          id: "m1",
          internalDate: "1760000000000",
          payload: {
            mimeType: "multipart/alternative",
            headers: [
              { name: "Subject", value: "Hello" },
              { name: "From", value: "a@example.test" },
            ],
            parts: [
              {
                mimeType: "text/plain",
                body: { data: Buffer.from("Mail body").toString("base64url") },
              },
            ],
          },
        });
      }
      return json({}, 404);
    });
    const connector = createGmailSourceConnector(transport);
    connector.validateConfig(config);
    const first = await connector.list({ sourceId: 1, config, cursor: null, limit: 2 });
    expect(first.items.map((item) => item.externalId)).toEqual(["m1", "m2"]);
    expect(first.exhausted).toBe(false);
    expect(first.nextCursor).toEqual({ pageToken: "page-2", historyId: "500" });
    expect(calls[0]!.url.pathname).toBe("/gmail/v1/users/me/profile");
    expect(calls[1]!.url.pathname).toBe("/gmail/v1/users/me/messages");
    expect(calls[1]!.url.searchParams.get("q")).toBe("is:unread");
    expect(calls[1]!.headers.get("authorization")).toBe("Bearer gmail-access-token");

    const second = await connector.list({
      sourceId: 1,
      config,
      cursor: first.nextCursor,
      limit: 2,
    });
    expect(second.items.map((item) => item.externalId)).toEqual(["m3"]);
    expect(second.exhausted).toBe(true);
    expect(second.nextCursor).toEqual({ historyId: "500" });
    expect(calls).toHaveLength(3);

    const fetched = await connector.fetch(first.items[0]!);
    expect(fetched.mime).toBe("text/plain");
    expect(fetched.revision).toBe("1760000000000");
    const text = fetched.bytes.toString("utf8");
    expect(text).toContain("Subject: Hello");
    expect(text).toContain("From: a@example.test");
    expect(text).toContain("Mail body");
  });

  it("incrementally lists added, updated and deleted/trashed messages from history", async () => {
    process.env.SOURCE_GMAIL_TEST_TOKEN = "gmail-access-token";
    const { transport, calls } = transportOf((url) => {
      if (url.pathname.endsWith("/history")) {
        return json({
          history: [
            {
              id: "501",
              messagesAdded: [
                { message: { id: "m-new", threadId: "t-new", labelIds: ["INBOX"] } },
                { message: { id: "m-updated", threadId: "t-updated", labelIds: ["INBOX"] } },
                { message: { id: "m-trashed", threadId: "t-trashed", labelIds: ["TRASH"] } },
              ],
              labelsAdded: [
                { message: { id: "m-labelled-trash", threadId: "t-trash" }, labelIds: ["TRASH"] },
              ],
              messagesDeleted: [{ message: { id: "m-deleted", threadId: "t-deleted" } }],
            },
          ],
          historyId: "600",
        });
      }
      return json({}, 404);
    });
    const connector = createGmailSourceConnector(transport);
    const page = await connector.list({
      sourceId: 1,
      config,
      cursor: { historyId: "500" },
      limit: 10,
    });
    expect(page.items).toContainEqual({ externalId: "m-deleted", deleted: true });
    expect(page.items).toContainEqual({ externalId: "m-trashed", deleted: true });
    expect(page.items).toContainEqual({ externalId: "m-labelled-trash", deleted: true });
    const updated = page.items.find((item) => item.externalId === "m-updated");
    expect(updated?.deleted).toBeUndefined();
    expect(updated?.detail).toMatchObject({
      kind: "gmail_message",
      authRef: "SOURCE_GMAIL_TEST_TOKEN",
    });
    expect(page.items.find((item) => item.externalId === "m-new")?.detail).toBeDefined();
    expect(page.exhausted).toBe(true);
    expect(page.nextCursor).toEqual({ historyId: "600" });
    expect(calls[0]!.url.pathname).toBe("/gmail/v1/users/me/history");
    expect(calls[0]!.url.searchParams.get("startHistoryId")).toBe("500");
    expect(calls[0]!.url.searchParams.get("maxResults")).toBe("10");
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer gmail-access-token");
  });

  it("pages history results and carries the latest historyId", async () => {
    process.env.SOURCE_GMAIL_TEST_TOKEN = "gmail-access-token";
    const { transport, calls } = transportOf((url) => {
      if (url.pathname.endsWith("/history") && url.searchParams.get("pageToken") === null) {
        return json({
          history: [
            {
              id: "510",
              messagesAdded: [{ message: { id: "m1", threadId: "t1" } }],
            },
          ],
          nextPageToken: "history-page-2",
          historyId: "610",
        });
      }
      if (
        url.pathname.endsWith("/history") &&
        url.searchParams.get("pageToken") === "history-page-2"
      ) {
        return json({
          history: [
            {
              id: "511",
              messagesAdded: [{ message: { id: "m2", threadId: "t2" } }],
            },
          ],
        });
      }
      return json({}, 404);
    });
    const connector = createGmailSourceConnector(transport);
    const first = await connector.list({
      sourceId: 1,
      config,
      cursor: { historyId: "500" },
      limit: 1,
    });
    expect(first.items.map((item) => item.externalId)).toEqual(["m1"]);
    expect(first.exhausted).toBe(false);
    expect(first.nextCursor).toEqual({
      startHistoryId: "500",
      pageToken: "history-page-2",
      historyId: "610",
    });

    const second = await connector.list({
      sourceId: 1,
      config,
      cursor: first.nextCursor,
      limit: 1,
    });
    expect(second.items.map((item) => item.externalId)).toEqual(["m2"]);
    expect(second.exhausted).toBe(true);
    expect(second.nextCursor).toEqual({ historyId: "610" });
    expect(calls[1]!.url.searchParams.get("startHistoryId")).toBe("500");
    expect(calls[1]!.url.searchParams.get("pageToken")).toBe("history-page-2");
  });

  it("falls back to profile historyId when history omits it", async () => {
    process.env.SOURCE_GMAIL_TEST_TOKEN = "gmail-access-token";
    const { transport, calls } = transportOf((url) => {
      if (url.pathname.endsWith("/history")) {
        return json({ history: [] });
      }
      if (url.pathname.endsWith("/profile")) {
        return json({ historyId: "700" });
      }
      return json({}, 404);
    });
    const connector = createGmailSourceConnector(transport);
    const page = await connector.list({
      sourceId: 1,
      config,
      cursor: { historyId: "650" },
      limit: 10,
    });
    expect(page.items).toEqual([]);
    expect(page.exhausted).toBe(true);
    expect(page.nextCursor).toEqual({ historyId: "700" });
    expect(calls.map((call) => call.url.pathname)).toEqual([
      "/gmail/v1/users/me/history",
      "/gmail/v1/users/me/profile",
    ]);
  });

  it("falls back to a full sync with a fresh cursor when historyId has expired", async () => {
    process.env.SOURCE_GMAIL_TEST_TOKEN = "gmail-access-token";
    const { transport, calls } = transportOf((url) => {
      if (url.pathname.endsWith("/history")) {
        return json({ error: { code: 404, message: "Requested entity was not found." } }, 404);
      }
      if (url.pathname.endsWith("/profile")) {
        return json({ historyId: "900" });
      }
      if (url.pathname.endsWith("/messages")) {
        return json({ messages: [{ id: "m1", threadId: "t1" }] });
      }
      return json({}, 404);
    });
    const connector = createGmailSourceConnector(transport);
    const page = await connector.list({
      sourceId: 1,
      config,
      cursor: { historyId: "old-expired" },
      limit: 10,
    });
    expect(page.items.map((item) => item.externalId)).toEqual(["m1"]);
    expect(page.exhausted).toBe(true);
    expect(page.nextCursor).toEqual({ historyId: "900" });
    expect(calls.map((call) => call.url.pathname)).toEqual([
      "/gmail/v1/users/me/history",
      "/gmail/v1/users/me/profile",
      "/gmail/v1/users/me/messages",
    ]);
    expect(calls[0]!.url.searchParams.get("startHistoryId")).toBe("old-expired");
  });

  it("rejects non-SOURCE refs, missing secrets and upstream errors", async () => {
    expect(() =>
      createGmailSourceConnector().validateConfig({ ...config, token_ref: "GMAIL_TOKEN" }),
    ).toThrow(/token_ref_must_start_with_SOURCE_/);
    expect(() =>
      createGmailSourceConnector().validateConfig(config),
    ).toThrow(/secret_not_configured:SOURCE_GMAIL_TEST_TOKEN/);
    process.env.SOURCE_GMAIL_TEST_TOKEN = "gmail-access-token";
    const { transport } = transportOf(() => json({ error: "forbidden" }, 403));
    await expect(
      createGmailSourceConnector(transport).list({
        sourceId: 1,
        config,
        cursor: null,
        limit: 10,
      }),
    ).rejects.toMatchObject({ code: "source_fetch_failed", message: "upstream_status_403" });
  });
});

describe("slack connector", () => {
  const config = {
    token_ref: "SOURCE_SLACK_TEST_TOKEN",
    channel_ids: ["C1", "C2"],
  };

  it("pages each channel, tracks max ts and resumes incrementally", async () => {
    process.env.SOURCE_SLACK_TEST_TOKEN = "xoxb-test-token";
    const { transport, calls } = transportOf((url) => {
      const channel = url.searchParams.get("channel");
      if (
        url.pathname === "/api/conversations.history" &&
        channel === "C1" &&
        url.searchParams.get("cursor") === null &&
        url.searchParams.get("oldest") === null
      ) {
        return json({
          ok: true,
          messages: [
            { ts: "1700000000.000100", user: "U1", text: "First line\nbody" },
            { ts: "1700000001.000200", text: "Second" },
          ],
          response_metadata: { next_cursor: "page-2" },
        });
      }
      if (
        url.pathname === "/api/conversations.history" &&
        channel === "C1" &&
        (url.searchParams.get("cursor") === "page-2" ||
          url.searchParams.get("oldest") !== null)
      ) {
        return json({ ok: true, messages: [] });
      }
      if (url.pathname === "/api/conversations.history" && channel === "C2") {
        return json({
          ok: true,
          messages: [{ ts: "1700000002.000300", user: "U2", text: "C2 message" }],
        });
      }
      return json({ ok: false, error: "channel_not_found" });
    });
    const connector = createSlackSourceConnector(transport);
    connector.validateConfig(config);
    const first = await connector.list({ sourceId: 1, config, cursor: null, limit: 2 });
    expect(first.items.map((item) => item.externalId)).toEqual([
      "C1:1700000000.000100",
      "C1:1700000001.000200",
    ]);
    expect(first.items[0]!.content).toContain("Channel: C1");
    expect(first.items[0]!.content).toContain("Author: U1");
    expect(first.items[0]!.title).toBe("First line");
    expect(first.exhausted).toBe(false);
    expect(first.nextCursor).toMatchObject({ channelIndex: 0, pageCursor: "page-2" });
    expect(calls[0]!.url.pathname).toBe("/api/conversations.history");
    expect(calls[0]!.url.searchParams.get("channel")).toBe("C1");
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer xoxb-test-token");

    const second = await connector.list({
      sourceId: 1,
      config,
      cursor: first.nextCursor,
      limit: 2,
    });
    expect(second.items).toEqual([]);
    expect(second.exhausted).toBe(false);
    expect(second.nextCursor).toMatchObject({
      channelIndex: 1,
      maxTs: { C1: "1700000001.000200" },
    });

    const third = await connector.list({
      sourceId: 1,
      config,
      cursor: second.nextCursor,
      limit: 2,
    });
    expect(third.items.map((item) => item.externalId)).toEqual(["C2:1700000002.000300"]);
    expect(third.exhausted).toBe(true);
    expect(third.nextCursor).toEqual({
      maxTs: { C1: "1700000001.000200", C2: "1700000002.000300" },
    });
    const maxTs = (third.nextCursor as { maxTs: Record<string, string> }).maxTs;

    const incremental = await connector.list({
      sourceId: 1,
      config,
      cursor: { maxTs, channelIndex: 0 },
      limit: 2,
    });
    expect(incremental.items).toEqual([]);
    expect(incremental.exhausted).toBe(false);
    expect(calls.at(-1)!.url.searchParams.get("oldest")).toBe("1700000001.000200");
  });

  it("discovers active channels when channel_ids is omitted", async () => {
    process.env.SOURCE_SLACK_TEST_TOKEN = "xoxb-test-token";
    const { transport, calls } = transportOf((url) => {
      if (url.pathname === "/api/conversations.list") {
        return json({
          ok: true,
          channels: [
            { id: "C1", is_archived: false },
            { id: "C2", is_archived: true },
          ],
        });
      }
      return json({
        ok: true,
        messages: [{ ts: "1700000000.000100", text: "hello" }],
      });
    });
    const connector = createSlackSourceConnector(transport);
    const page = await connector.list({
      sourceId: 1,
      config: { token_ref: "SOURCE_SLACK_TEST_TOKEN" },
      cursor: null,
      limit: 10,
    });
    expect(page.items.map((item) => item.externalId)).toEqual(["C1:1700000000.000100"]);
    expect(page.exhausted).toBe(true);
    expect(calls.map((call) => call.url.pathname)).toEqual([
      "/api/conversations.list",
      "/api/conversations.history",
    ]);
  });

  it("rejects non-SOURCE refs, missing secrets and Slack API errors", async () => {
    expect(() =>
      createSlackSourceConnector().validateConfig({ ...config, token_ref: "SLACK_TOKEN" }),
    ).toThrow(/token_ref_must_start_with_SOURCE_/);
    expect(() =>
      createSlackSourceConnector().validateConfig(config),
    ).toThrow(/secret_not_configured:SOURCE_SLACK_TEST_TOKEN/);
    process.env.SOURCE_SLACK_TEST_TOKEN = "xoxb-test-token";
    const { transport } = transportOf(() => json({ ok: false, error: "invalid_auth" }));
    await expect(
      createSlackSourceConnector(transport).list({
        sourceId: 1,
        config,
        cursor: null,
        limit: 10,
      }),
    ).rejects.toMatchObject({ code: "source_fetch_failed", message: "slack_invalid_auth" });
  });
});
