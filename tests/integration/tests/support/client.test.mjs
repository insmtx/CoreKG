import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { assertNoAutoIncrementId, createClient, multipart, poll } from "./client.mjs";

async function withServer(handler, fn) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function collect(request) {
  return new Promise((resolve) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

test("sends the bearer token and parses JSON", async () => {
  await withServer(
    async (request, response) => {
      assert.equal(request.headers.authorization, "Bearer abc");
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ ok: true }));
    },
    async (baseUrl) => {
      const client = createClient({ baseUrl, token: "abc" });
      assert.deepEqual(await client.get("/v3/ping"), { ok: true });
    },
  );
});

test("throws with status and trace on non-2xx", async () => {
  await withServer(
    (_request, response) => {
      response.statusCode = 403;
      response.setHeader("x-trace-id", "trace-1");
      response.end(JSON.stringify({ code: "forbidden" }));
    },
    async (baseUrl) => {
      const client = createClient({ baseUrl, token: "abc" });
      await assert.rejects(
        () => client.get("/v3/denied"),
        (error) => {
          assert.equal(error.status, 403);
          assert.equal(error.traceId, "trace-1");
          assert.match(error.message, /403/);
          return true;
        },
      );
    },
  );
});

test("uploads multipart without a JSON content type", async () => {
  await withServer(
    async (request, response) => {
      assert.match(request.headers["content-type"] ?? "", /multipart\/form-data/);
      const body = (await collect(request)).toString("utf8");
      assert.match(body, /namespace_id/);
      assert.match(body, /hello-marker/);
      response.end(JSON.stringify({ document: { id: "doc-1" } }));
    },
    async (baseUrl) => {
      const client = createClient({ baseUrl, token: "abc" });
      const form = multipart({ namespace_id: "ns-1" }, { name: "a.md", mime: "text/markdown", body: "hello-marker" });
      const body = await client.post("/v3/documents", form, { raw: true });
      assert.equal(body.document.id, "doc-1");
    },
  );
});

test("parses SSE data blocks and sees DONE", async () => {
  await withServer(
    (_request, response) => {
      response.setHeader("content-type", "text/event-stream");
      response.end('data: {"delta":"a"}\n\ndata: {"delta":"b"}\n\ndata: [DONE]\n\n');
    },
    async (baseUrl) => {
      const client = createClient({ baseUrl, token: "abc" });
      const result = await client.sse("/v3/chat/completions", { body: { stream: true } });
      assert.equal(result.done, true);
      assert.deepEqual(result.data, ['{"delta":"a"}', '{"delta":"b"}']);
    },
  );
});

test("polls until the predicate returns a value", async () => {
  let count = 0;
  const value = await poll(() => {
    count += 1;
    return count < 3 ? undefined : `ready-${count}`;
  }, { intervalMs: 1, timeoutMs: 1000 });
  assert.equal(value, "ready-3");
});

test("rejects numeric auto-increment ids", () => {
  assert.throws(() => assertNoAutoIncrementId({ items: [{ id: 1 }] }), /auto-increment/);
  assert.doesNotThrow(() => assertNoAutoIncrementId({ items: [{ id: "pub-1" }] }));
});
