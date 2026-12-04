/**
 * Offline end-to-end acceptance over the public HTTP surface.
 * Every step talks to the web entrypoint; failures are reported, not hidden.
 */
const config = {
  webUrl: (process.env.WEB_URL ?? "http://127.0.0.1:8088").replace(/\/+$/, ""),
  email: process.env.ADMIN_EMAIL ?? process.env.BOOTSTRAP_ADMIN_EMAIL ?? "",
  password: process.env.ADMIN_PASSWORD ?? process.env.BOOTSTRAP_ADMIN_PASSWORD ?? "",
  timeoutMs: Number(process.env.ACCEPTANCE_TIMEOUT_MS ?? 180_000),
};

const json = (value) => JSON.stringify(value);

async function request(path, { method = "GET", token, body, headers = {}, raw = false } = {}) {
  const response = await fetch(`${config.webUrl}${path}`, {
    method,
    headers: {
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...(body === undefined || raw ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: raw ? body : JSON.stringify(body) }),
    signal: AbortSignal.timeout(config.timeoutMs),
  });
  const text = await response.text();
  let payload;
  try {
    payload = text === "" ? {} : JSON.parse(text);
  } catch {
    payload = text;
  }
  return { status: response.status, headers: response.headers, body: payload };
}

function expectOk(response, label) {
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`${label}: HTTP ${response.status} ${json(response.body)}`);
  }
  return response.body;
}

async function waitFor(label, fn) {
  const deadline = Date.now() + config.timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error(`${label}: timed out after ${config.timeoutMs}ms`);
}

function assertNoAutoIncrementId(value, path = "$") {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoAutoIncrementId(item, `${path}[${index}]`));
    return;
  }
  if (typeof value !== "object" || value === null) return;
  for (const [key, item] of Object.entries(value)) {
    if (key === "id" && typeof item === "number") {
      throw new Error(`auto-increment id leaked at ${path}.id`);
    }
    assertNoAutoIncrementId(item, `${path}.${key}`);
  }
}

function multipart(fields, file) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  form.append("file", new Blob([file.body], { type: file.mime }), file.name);
  return form;
}

async function sse(path, token, body) {
  const response = await fetch(`${config.webUrl}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(config.timeoutMs),
  });
  if (!response.ok) {
    throw new Error(`chat stream: HTTP ${response.status} ${await response.text()}`);
  }
  const text = await response.text();
  const chunks = text
    .split("\n\n")
    .map((block) => block.trim())
    .filter((block) => block.startsWith("data:"))
    .map((block) => block.slice("data:".length).trim())
    .filter((data) => data !== "[DONE]" && data !== "");
  const deltas = chunks
    .map((data) => JSON.parse(data))
    .flatMap((chunk) => chunk.choices ?? [])
    .map((choice) => choice.delta?.content ?? "");
  const final = chunks.length === 0 ? {} : JSON.parse(chunks[chunks.length - 1]);
  return { done: text.trimEnd().endsWith("data: [DONE]"), content: deltas.join(""), final };
}

export async function runAcceptance(overrides = {}) {
  const settings = { ...config, ...overrides };
  const items = [];
  const state = {};

  const steps = [
    ["login", async () => {
      if (settings.email === "" || settings.password === "") {
        throw new Error("ADMIN_EMAIL and ADMIN_PASSWORD are required");
      }
      const response = await request("/v3/auth/login/password", {
        method: "POST",
        body: { username: settings.email, password: settings.password },
      });
      const body = expectOk(response, "login");
      if (body.login_status !== "success" || typeof body.jwt_token !== "string") {
        throw new Error(`login: ${json(body)}`);
      }
      state.token = body.jwt_token;
      return `user ${body.user_id}`;
    }],
    ["workspace and space", async () => {
      const workspaces = expectOk(await request("/v3/workspaces", { token: state.token }), "workspaces");
      const workspace = workspaces.items?.[0];
      if (workspace === undefined) throw new Error("no workspace");
      const name = `Acceptance ${Date.now()}`;
      const created = expectOk(
        await request("/v3/spaces", {
          method: "POST",
          token: state.token,
          body: { workspace: workspace.id, name },
        }),
        "create space",
      );
      state.space = created.id;
      const listed = expectOk(
        await request("/v3/spaces", { token: state.token }),
        "list spaces",
      );
      if (!listed.items.some((item) => item.id === state.space)) {
        throw new Error("created space missing from list");
      }
      return `space ${state.space}`;
    }],
    ["upload document", async () => {
      state.marker = `marker-${Date.now()}`;
      const form = multipart(
        { space_id: state.space },
        {
          name: `acceptance-${state.marker}.md`,
          mime: "text/markdown",
          body: `# 验收\n\n${state.marker} 是本次离线验收文档的唯一标记。\n`,
        },
      );
      const created = expectOk(
        await request("/v3/documents", { method: "POST", token: state.token, body: form, raw: true }),
        "upload",
      );
      state.document = created.document.id;
      return `document ${state.document}`;
    }],
    ["parse and passage", async () => {
      await waitFor("parse", async () => {
        const detail = expectOk(
          await request(`/v3/documents/${state.document}`, { token: state.token }),
          "document detail",
        );
        const version = detail.versions?.[0];
        if (version?.parse_status === "parsed") return true;
        if (version?.parse_status === "failed") throw new Error("parse failed");
        return undefined;
      });
      state.passages = await waitFor("passages", async () => {
        const list = expectOk(
          await request(`/v3/documents/${state.document}/passages`, { token: state.token }),
          "passages",
        );
        return list.items?.length > 0 ? list.items : undefined;
      });
      return `${state.passages.length} passage(s)`;
    }],
    ["retrieval with evidence", async () => {
      const result = expectOk(
        await request("/v3/retrieval/query", {
          method: "POST",
          token: state.token,
          body: {
            space_public_ids: [state.space],
            query: state.marker,
            include_evidence: true,
            top_k: 5,
          },
        }),
        "retrieval",
      );
      const item = result.items?.[0];
      if (item === undefined) throw new Error("retrieval returned no items");
      const evidence = item.evidence?.[0]?.public_id;
      if (evidence === undefined) throw new Error("retrieval item has no evidence");
      state.evidence = evidence;
      assertNoAutoIncrementId(result);
      return `passage ${item.passage_public_id}`;
    }],
    ["chat non-stream and stream", async () => {
      const body = {
        messages: [{ role: "user", content: state.marker }],
        space_public_ids: [state.space],
      };
      const answer = expectOk(
        await request("/v3/chat/completions", { method: "POST", token: state.token, body }),
        "chat",
      );
      if (!Array.isArray(answer.references) || answer.references.length === 0) {
        throw new Error("chat answer has no references");
      }
      const streamed = await sse("/v3/chat/completions", state.token, { ...body, stream: true });
      if (!streamed.done) throw new Error("SSE did not end with [DONE]");
      if (streamed.content.length === 0) throw new Error("SSE produced no content");
      if (!Array.isArray(streamed.final.references) || streamed.final.references.length === 0) {
        throw new Error("SSE final chunk has no references");
      }
      return `${answer.references.length} reference(s), stream ${streamed.content.length} chars`;
    }],
    ["evidence lookup", async () => {
      const evidence = expectOk(
        await request(`/v3/evidences/${state.evidence}`, { token: state.token }),
        "evidence",
      );
      if (evidence.public_id !== state.evidence || typeof evidence.content !== "string") {
        throw new Error(`unexpected evidence payload ${json(evidence)}`);
      }
      return evidence.type;
    }],
    ["MCP tools", async () => {
      const headers = { accept: "application/json, text/event-stream" };
      const listed = expectOk(
        await request("/v3/mcp", {
          method: "POST",
          token: state.token,
          headers,
          body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
        }),
        "mcp tools/list",
      );
      const tools = listed.result?.tools ?? [];
      if (tools.length !== 26) throw new Error(`expected 26 tools, got ${tools.length}`);
      if (!tools.some((tool) => tool.name === "search")) throw new Error("search tool missing");
      const called = expectOk(
        await request("/v3/mcp", {
          method: "POST",
          token: state.token,
          headers,
          body: {
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: {
              name: "search",
              arguments: { space_public_ids: [state.space], query: state.marker },
            },
          },
        }),
        "mcp tools/call",
      );
      const text = called.result?.content?.[0]?.text ?? "";
      if (!text.includes("items")) throw new Error(`unexpected search result ${text}`);
      // The JSON-RPC envelope carries a client-supplied request id; check only the payload.
      assertNoAutoIncrementId(listed.result);
      assertNoAutoIncrementId(JSON.parse(text));
      return `${tools.length} tools`;
    }],
    ["graph routing", async () => {
      const entities = expectOk(
        await request(`/v3/entities?space_id=${state.space}`, { token: state.token }),
        "insgraph entities",
      );
      if (!Array.isArray(entities.items)) throw new Error("insgraph did not answer with items");
      return "insgraph reachable through nginx";
    }],
    ["embeddings and rerank", async () => {
      const embedded = expectOk(
        await request("/v3/embeddings", {
          method: "POST",
          token: state.token,
          body: { input: ["hello"] },
        }),
        "embeddings",
      );
      const vector = embedded.data?.[0]?.embedding;
      if (!Array.isArray(vector) || vector.length !== 1024) {
        throw new Error(`embedding is not 1024-d: ${vector?.length}`);
      }
      if (embedded.usage === undefined) throw new Error("embeddings has no usage");
      const reranked = expectOk(
        await request("/v3/rerank", {
          method: "POST",
          token: state.token,
          body: { query: "hello", documents: ["hello world", "bye"], top_n: 2 },
        }),
        "rerank",
      );
      if (typeof reranked.results?.[0]?.relevance_score !== "number") {
        throw new Error("rerank has no score");
      }
      return "1024-d";
    }],
    ["legacy envelope", async () => {
      const response = await request("/v3/keapi.Search", {
        method: "POST",
        token: state.token,
        body: { request: { forest_ids: [999_999], query: "hi" } },
      });
      const body = response.body;
      if (typeof body !== "object" || body === null || !("code" in body)) {
        throw new Error(`not a legacy envelope: ${json(body)}`);
      }
      if (response.status >= 500) throw new Error(`legacy returned ${response.status}`);
      if (response.headers.get("deprecated") !== "true") throw new Error("missing Deprecated header");
      if (response.headers.get("sunset") === null) throw new Error("missing Sunset header");
      assertNoAutoIncrementId(body);
      return `code ${body.code}`;
    }],
  ];

  let failed = false;
  for (const [name, fn] of steps) {
    if (failed) {
      items.push({ name, status: "FAIL", detail: "skipped after an earlier failure" });
      continue;
    }
    try {
      items.push({ name, status: "PASS", detail: await fn() });
    } catch (error) {
      failed = true;
      items.push({ name, status: "FAIL", detail: error instanceof Error ? error.message : String(error) });
    }
  }
  return { ok: items.every((item) => item.status === "PASS"), items };
}

const isMain = process.argv[1]?.endsWith("acceptance.mjs") ?? false;
if (isMain) {
  const report = await runAcceptance();
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}
