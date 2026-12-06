/**
 * Offline end-to-end acceptance over the public HTTP surface.
 * Every step talks to the web entrypoint; failures are reported, not hidden.
 */
const config = {
  webUrl: (process.env.WEB_URL ?? "http://127.0.0.1:8088").replace(/\/+$/, ""),
  email: process.env.ADMIN_EMAIL ?? process.env.BOOTSTRAP_ADMIN_EMAIL ?? "",
  password: process.env.ADMIN_PASSWORD ?? process.env.BOOTSTRAP_ADMIN_PASSWORD ?? "",
  domainName: process.env.ADMIN_DOMAIN ?? process.env.BOOTSTRAP_DOMAIN_NAME ?? "",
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

  /** Waits until the newest version is parsed, and indexed unless asked otherwise. */
  const waitForVersion = async (documentId, { indexed = true } = {}) => {
    return waitFor("document version", async () => {
      const detail = expectOk(
        await request(`/v3/documents/${documentId}`, { token: state.token }),
        "document detail",
      );
      const version = detail.versions?.[0];
      if (version?.parse_status === "failed") throw new Error("parse failed");
      if (version?.parse_status !== "parsed") return undefined;
      if (indexed && version?.index_status !== "indexed") return undefined;
      return { detail, version };
    });
  };

  const steps = [
    ["login", async () => {
      if (settings.email === "" || settings.password === "") {
        throw new Error("ADMIN_EMAIL and ADMIN_PASSWORD are required");
      }
      const response = await request("/v3/auth/login/password", {
        method: "POST",
        body: {
          username: settings.email,
          password: settings.password,
          ...(settings.domainName === "" ? {} : { domain_name: settings.domainName }),
        },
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
      state.workspace = workspace.id;
      const listed = expectOk(
        await request("/v3/spaces", { token: state.token }),
        "list spaces",
      );
      if (!listed.items.some((item) => item.id === state.space)) {
        throw new Error("created space missing from list");
      }
      return `space ${state.space}`;
    }],
    ["organization and profile", async () => {
      const me = expectOk(await request("/v3/auth/me", { token: state.token }), "me");
      if (me.uin?.role !== "sys_admin") throw new Error(`login lacks admin role: ${json(me.uin)}`);
      const orgName = `${me.org.name} ${Date.now()}`;
      const renamed = expectOk(
        await request("/v3/organization", {
          method: "PATCH",
          token: state.token,
          body: { name: orgName },
        }),
        "rename organization",
      );
      if (renamed.name !== orgName) throw new Error("organization rename not persisted");
      const profile = expectOk(
        await request("/v3/auth/me", {
          method: "PATCH",
          token: state.token,
          body: { name: "Acceptance Admin" },
        }),
        "update profile",
      );
      if (profile.user?.displayName !== "Acceptance Admin") {
        throw new Error(`profile update not persisted ${json(profile)}`);
      }
      const after = expectOk(await request("/v3/auth/me", { token: state.token }), "me after");
      if (after.org.name !== orgName || after.user.displayName !== "Acceptance Admin") {
        throw new Error(`reload lost changes ${json(after)}`);
      }
      expectOk(
        await request("/v3/organization", {
          method: "PATCH",
          token: state.token,
          body: { name: me.org.name },
        }),
        "restore organization",
      );
      expectOk(
        await request("/v3/auth/me", {
          method: "PATCH",
          token: state.token,
          body: { name: me.user.displayName ?? me.user.email ?? "" },
        }),
        "restore profile",
      );
      return `${renamed.id} ${me.uin.role}`;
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
      // The current version only flips after indexing, so wait for both before
      // asking for passages or retrieval.
      await waitForVersion(state.document);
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
    ["chat sessions", async () => {
      const session = expectOk(
        await request("/v3/chat/sessions", {
          method: "POST",
          token: state.token,
          body: {
            space_public_ids: [state.space],
            mode: "forest",
            title: `Session ${Date.now()}`,
          },
        }),
        "create chat session",
      );
      const asked = expectOk(
        await request(`/v3/chat/sessions/${session.public_id}/messages`, {
          method: "POST",
          token: state.token,
          body: { question: state.marker, stream: false },
        }),
        "ask in chat session",
      );
      if (typeof asked.message?.content !== "string") {
        throw new Error("session answer has no content");
      }
      const messages = expectOk(
        await request(`/v3/chat/sessions/${session.public_id}/messages?limit=100`, {
          token: state.token,
        }),
        "list chat messages",
      );
      const roles = messages.items.map((item) => item.role).sort();
      if (roles.join(",") !== "assistant,user") {
        throw new Error(`unexpected message roles ${roles}`);
      }
      const renamed = expectOk(
        await request(`/v3/chat/sessions/${session.public_id}`, {
          method: "PATCH",
          token: state.token,
          body: { title: "Renamed session" },
        }),
        "rename chat session",
      );
      if (renamed.title !== "Renamed session") throw new Error("session rename not persisted");
      const removed = await request(`/v3/chat/sessions/${session.public_id}`, {
        method: "DELETE",
        token: state.token,
      });
      if (removed.status !== 204) throw new Error(`delete chat session: HTTP ${removed.status}`);
      const gone = await request(`/v3/chat/sessions/${session.public_id}`, { token: state.token });
      if (gone.status !== 404) throw new Error(`deleted session still readable: HTTP ${gone.status}`);
      return `${messages.items.length} messages`;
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
    ["graph create and query", async () => {
      const graph = expectOk(
        await request("/v3/graphs", {
          method: "POST",
          token: state.token,
          body: { workspace: state.workspace, name: `Acceptance ${Date.now()}` },
        }),
        "create graph",
      );
      expectOk(
        await request(`/v3/graphs/${graph.public_id}/template`, {
          method: "POST",
          token: state.token,
          body: {
            tags: [{ name: "Person" }, { name: "City" }],
            edges: [{ name: "lives_in", source: "Person", target: "City" }],
          },
        }),
        "graph template",
      );
      const tags = expectOk(
        await request(`/v3/graphs/${graph.public_id}/tags`, { token: state.token }),
        "graph tags",
      );
      const edges = expectOk(
        await request(`/v3/graphs/${graph.public_id}/edges`, { token: state.token }),
        "graph edges",
      );
      const person = tags.items.find((tag) => tag.tag_name === "Person");
      const city = tags.items.find((tag) => tag.tag_name === "City");
      const edge = edges.items.find((item) => item.name === "lives_in");
      if (person === undefined || city === undefined || edge === undefined) {
        throw new Error("graph template did not create tags and edges");
      }
      const alice = expectOk(
        await request(`/v3/graphs/${graph.public_id}/nodes`, {
          method: "POST",
          token: state.token,
          body: { tag_id: person.tag_id, name: "Alice" },
        }),
        "create person node",
      );
      const paris = expectOk(
        await request(`/v3/graphs/${graph.public_id}/nodes`, {
          method: "POST",
          token: state.token,
          body: { tag_id: city.tag_id, name: "Paris" },
        }),
        "create city node",
      );
      expectOk(
        await request(`/v3/graphs/${graph.public_id}/relations`, {
          method: "POST",
          token: state.token,
          body: { type_id: edge.edge_id, subject: alice.public_id, object: paris.public_id },
        }),
        "create relation",
      );
      const subgraph = expectOk(
        await request(`/v3/graphs/${graph.public_id}/query`, {
          method: "POST",
          token: state.token,
          body: { start: alice.public_id, depth: 1 },
        }),
        "graph query",
      );
      if (subgraph.nodes?.length !== 2 || subgraph.edges?.length !== 1) {
        throw new Error(`graph query returned ${subgraph.nodes?.length} nodes`);
      }
      const removed = await request(`/v3/graphs/${graph.public_id}`, {
        method: "DELETE",
        token: state.token,
      });
      if (removed.status !== 204 && removed.status !== 200) {
        throw new Error(`archive graph: HTTP ${removed.status}`);
      }
      return `${graph.public_id} 1 edge`;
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
    ["document versions and delete", async () => {
      const space = expectOk(
        await request("/v3/spaces", {
          method: "POST",
          token: state.token,
          body: { workspace: state.workspace, name: `Versions ${Date.now()}` },
        }),
        "create version space",
      );
      const first = expectOk(
        await request("/v3/documents", {
          method: "POST",
          token: state.token,
          body: multipart(
            { space_id: space.id },
            { name: "versions.md", mime: "text/markdown", body: "# v1\nversion-one-marker\n" },
          ),
          raw: true,
        }),
        "upload v1",
      );
      const documentId = first.document.id;
      await waitForVersion(documentId);
      const secondMarker = `version-two-${Date.now()}`;
      const second = expectOk(
        await request(`/v3/documents/${documentId}/versions`, {
          method: "POST",
          token: state.token,
          body: multipart(
            {},
            {
              name: "versions.md",
              mime: "text/markdown",
              body: `# v2\n${secondMarker}\n`,
            },
          ),
          raw: true,
        }),
        "upload v2",
      );
      await waitForVersion(documentId);
      expectOk(
        await request(`/v3/documents/${documentId}/versions/${second.version.version_no}/current`, {
          method: "POST",
          token: state.token,
        }),
        "switch version",
      );
      const passages = expectOk(
        await request(`/v3/documents/${documentId}/passages`, { token: state.token }),
        "version passages",
      );
      if (!passages.items.some((item) => item.content.includes(secondMarker))) {
        throw new Error("switched version is not readable");
      }
      const removed = await request(`/v3/documents/${documentId}`, {
        method: "DELETE",
        token: state.token,
      });
      if (removed.status !== 204) throw new Error(`delete: HTTP ${removed.status}`);
      const gone = await request(`/v3/documents/${documentId}`, { token: state.token });
      if (gone.status !== 404) throw new Error(`deleted document still readable: HTTP ${gone.status}`);
      return `document ${documentId}`;
    }],
    ["excel import", async () => {
      const space = expectOk(
        await request("/v3/spaces", {
          method: "POST",
          token: state.token,
          body: { workspace: state.workspace, name: `Excel ${Date.now()}` },
        }),
        "create excel space",
      );
      const created = expectOk(
        await request("/v3/documents", {
          method: "POST",
          token: state.token,
          body: multipart(
            { space_id: space.id },
            { name: "scores.csv", mime: "text/csv", body: "name,score\nalice,1\nbob,2\n" },
          ),
          raw: true,
        }),
        "upload csv",
      );
      const documentId = created.document.id;
      await waitForVersion(documentId, { indexed: false });
      const sheets = expectOk(
        await request(`/v3/excel/sheets?document_id=${documentId}`, { token: state.token }),
        "excel sheets",
      );
      const sheet = sheets.items?.[0];
      if (sheet === undefined) throw new Error("excel sheet missing");
      const rows = expectOk(
        await request(`/v3/excel/sheets/${sheet.id}/rows?limit=10`, { token: state.token }),
        "excel rows",
      );
      if (rows.total !== 2 || rows.columns?.length !== 2) {
        throw new Error(`unexpected excel rows ${json(rows)}`);
      }
      const asked = expectOk(
        await request("/v3/excel/ask", {
          method: "POST",
          token: state.token,
          body: { space_id: space.id, sheet_ids: [sheet.id], question: "列出所有行" },
        }),
        "excel ask",
      );
      if (asked.rows?.length !== 2 || typeof asked.answer !== "string") {
        throw new Error(`unexpected excel answer ${json(asked)}`);
      }
      return `${rows.total} rows, ask ${asked.rows.length}`;
    }],
    ["qa knowledge base", async () => {
      const space = expectOk(
        await request("/v3/spaces", {
          method: "POST",
          token: state.token,
          body: {
            workspace: state.workspace,
            name: `QA ${Date.now()}`,
            data_source_type: "qa",
          },
        }),
        "create qa space",
      );
      const pair = expectOk(
        await request("/v3/qa-pairs", {
          method: "POST",
          token: state.token,
          body: {
            space_id: space.id,
            question: `How to deploy ${state.marker}?`,
            answer: "Run make check, then build.",
            sub_questions: ["deployment steps", "how to release"],
          },
        }),
        "create qa pair",
      );
      if (pair.sub_questions?.length !== 2) {
        throw new Error(`qa pair sub questions missing ${json(pair)}`);
      }
      const found = expectOk(
        await request(`/v3/qa-pairs?space_id=${space.id}&q=deploy`, { token: state.token }),
        "search qa pairs",
      );
      if (found.total !== 1 || found.items[0].id !== pair.id) {
        throw new Error(`qa search mismatch ${json(found)}`);
      }
      const preview = expectOk(
        await request("/v3/qa-pairs/import", {
          method: "POST",
          token: state.token,
          body: multipart(
            { space_id: space.id },
            { name: "qa.csv", mime: "text/csv", body: "question,answer\nSLA?,24 hours\nPrice?,10 EUR\n" },
          ),
          raw: true,
        }),
        "preview qa import",
      );
      if (preview.items?.length !== 2) throw new Error(`qa import preview ${json(preview)}`);
      const committed = expectOk(
        await request("/v3/qa-pairs/bulk", {
          method: "POST",
          token: state.token,
          body: { space_id: space.id, items: preview.items },
        }),
        "commit qa import",
      );
      if (committed.created !== 2) throw new Error(`qa import commit ${json(committed)}`);
      const patched = expectOk(
        await request(`/v3/qa-pairs/${pair.id}`, {
          method: "PATCH",
          token: state.token,
          body: {
            answer: "Run make check, then docker build.",
            sub_questions: pair.sub_questions.map((item, index) => ({
              id: item.id,
              question: index === 0 ? "release steps" : item.question,
              deleted: index === 1,
            })),
          },
        }),
        "update qa pair",
      );
      if (patched.sub_questions?.length !== 1) {
        throw new Error(`qa sub question diff ${json(patched)}`);
      }
      const disabled = expectOk(
        await request("/v3/qa-pairs/enabled", {
          method: "POST",
          token: state.token,
          body: { space_id: space.id, ids: [pair.id], enabled: false },
        }),
        "disable qa pair",
      );
      if (disabled.changed !== 1) throw new Error(`qa enable toggle ${json(disabled)}`);
      const removed = await request(`/v3/qa-pairs/${pair.id}`, {
        method: "DELETE",
        token: state.token,
      });
      if (removed.status !== 204) throw new Error(`delete qa pair: HTTP ${removed.status}`);
      return `${found.total + committed.created} pairs`;
    }],
    ["member isolation", async () => {
      const email = `member-${Date.now()}@mtx.com`;
      const member = expectOk(
        await request("/v3/members", {
          method: "POST",
          token: state.token,
          body: { email, name: "Isolation Probe", password: "probe-pass-123" },
        }),
        "create member",
      );
      if (member.email !== email) throw new Error("member email mismatch");
      const loggedIn = expectOk(
        await request("/v3/auth/login/password", {
          method: "POST",
          body: {
            username: email,
            password: "probe-pass-123",
            ...(settings.domainName === "" ? {} : { domain_name: settings.domainName }),
          },
        }),
        "member login",
      );
      const denied = await request(`/v3/documents?space_id=${state.space}`, {
        token: loggedIn.jwt_token,
      });
      if (denied.status !== 403) {
        throw new Error(`member read private space: HTTP ${denied.status}`);
      }
      state.member = { id: member.id, token: loggedIn.jwt_token };
      return `member ${member.id}`;
    }],
    ["space permissions", async () => {
      const member = state.member;
      if (member === undefined) throw new Error("member isolation did not run");
      const space = expectOk(
        await request("/v3/spaces", {
          method: "POST",
          token: state.token,
          body: { workspace: state.workspace, name: `Acl ${Date.now()}` },
        }),
        "create acl space",
      );
      const initial = expectOk(
        await request(`/v3/spaces/${space.id}/acl`, { token: state.token }),
        "read acl",
      );
      if (initial.public_scope !== "custom" || initial.manager_ids.length !== 1) {
        throw new Error(`bad initial acl ${json(initial)}`);
      }
      const manager = initial.manager_ids[0];
      const writeAcl = (scope, viewerIds) =>
        request(`/v3/spaces/${space.id}/acl`, {
          method: "PUT",
          token: state.token,
          body: { public_scope: scope, manager_ids: [manager], scope_ids: viewerIds },
        });

      const hidden = expectOk(
        await request("/v3/spaces", { token: member.token }),
        "member spaces before grant",
      );
      if (hidden.items.some((item) => item.id === space.id)) {
        throw new Error("unbound member sees space");
      }
      const unbound = await request(`/v3/spaces/${space.id}`, { token: member.token });
      if (unbound.status !== 404) throw new Error(`unbound read: HTTP ${unbound.status}`);

      expectOk(await writeAcl("custom", [member.id]), "grant viewer");
      const listed = expectOk(
        await request("/v3/spaces", { token: member.token }),
        "member spaces after grant",
      );
      const granted = listed.items.find((item) => item.id === space.id);
      if (granted === undefined) throw new Error("viewer cannot see granted space");
      if (granted.is_admin !== false) throw new Error("viewer marked as space admin");
      expectOk(
        await request(`/v3/documents?space_id=${space.id}`, { token: member.token }),
        "viewer reads documents",
      );
      const rename = await request(`/v3/spaces/${space.id}`, {
        method: "PATCH",
        token: member.token,
        body: { name: "hijack" },
      });
      if (rename.status !== 403) throw new Error(`viewer rename: HTTP ${rename.status}`);
      const grant = await request(`/v3/spaces/${space.id}/acl`, {
        method: "PUT",
        token: member.token,
        body: { public_scope: "company", manager_ids: [manager], scope_ids: [] },
      });
      if (grant.status !== 403) throw new Error(`viewer acl write: HTTP ${grant.status}`);

      expectOk(await writeAcl("company", []), "switch to company scope");
      const shared = expectOk(
        await request("/v3/spaces", { token: member.token }),
        "member spaces company",
      );
      if (!shared.items.some((item) => item.id === space.id)) {
        throw new Error("company space invisible to org member");
      }
      expectOk(await writeAcl("custom", []), "revoke viewer");
      const revoked = expectOk(
        await request("/v3/spaces", { token: member.token }),
        "member spaces after revoke",
      );
      if (revoked.items.some((item) => item.id === space.id)) {
        throw new Error("revoked member still sees space");
      }

      const removed = await request(`/v3/spaces/${space.id}`, {
        method: "DELETE",
        token: state.token,
      });
      if (removed.status !== 204) throw new Error(`archive acl space: HTTP ${removed.status}`);
      return `viewer ${member.id}`;
    }],
    ["chat projects", async () => {
      const member = state.member;
      if (member === undefined) throw new Error("member isolation did not run");
      const projectName = `Project ${Date.now()}`;
      const project = expectOk(
        await request("/v3/chat/projects", {
          method: "POST",
          token: state.token,
          body: { name: projectName },
        }),
        "create project",
      );
      const listed = expectOk(
        await request("/v3/chat/projects", { token: state.token }),
        "list projects",
      );
      if (!listed.items.some((item) => item.public_id === project.public_id)) {
        throw new Error("created project missing from list");
      }
      const session = expectOk(
        await request("/v3/chat/sessions", {
          method: "POST",
          token: state.token,
          body: {
            space_public_ids: [state.space],
            project_public_id: project.public_id,
            title: "Grouped",
          },
        }),
        "create grouped session",
      );
      const grouped = expectOk(
        await request(
          `/v3/chat/sessions?project_id=${encodeURIComponent(project.public_id)}`,
          { token: state.token },
        ),
        "list grouped sessions",
      );
      if (!grouped.items.some((item) => item.public_id === session.public_id)) {
        throw new Error("session missing from project");
      }
      const detail = expectOk(
        await request(`/v3/chat/projects/${project.public_id}`, { token: state.token }),
        "project detail",
      );
      if (detail.space_public_ids?.[0] !== state.space) {
        throw new Error(`project spaces ${json(detail)}`);
      }
      const foreign = await request(`/v3/chat/projects/${project.public_id}`, {
        token: member.token,
      });
      if (foreign.status !== 404) throw new Error(`foreign project: HTTP ${foreign.status}`);
      const ungrouped = expectOk(
        await request(
          `/v3/chat/sessions?project_id=none&limit=100`,
          { token: state.token },
        ),
        "list ungrouped sessions",
      );
      if (ungrouped.items.some((item) => item.public_id === session.public_id)) {
        throw new Error("grouped session listed as ungrouped");
      }
      expectOk(
        await request(`/v3/chat/sessions/${session.public_id}/move`, {
          method: "POST",
          token: state.token,
          body: { project_public_id: null },
        }),
        "move session out",
      );
      const emptied = expectOk(
        await request(
          `/v3/chat/sessions?project_id=${encodeURIComponent(project.public_id)}`,
          { token: state.token },
        ),
        "project sessions after move",
      );
      if (emptied.items.length !== 0) throw new Error("moved session still grouped");
      const renamed = expectOk(
        await request(`/v3/chat/projects/${project.public_id}`, {
          method: "PATCH",
          token: state.token,
          body: { name: `${projectName} 2` },
        }),
        "rename project",
      );
      if (renamed.name !== `${projectName} 2`) throw new Error("project rename lost");
      const removed = await request(
        `/v3/chat/projects/${project.public_id}?move_to_free=true`,
        { method: "DELETE", token: state.token },
      );
      if (removed.status !== 204) throw new Error(`delete project: HTTP ${removed.status}`);
      return projectName;
    }],
    ["knowledge tags and lexicon", async () => {
      const stamp = Date.now();
      const group = expectOk(
        await request("/v3/tag-groups", {
          method: "POST",
          token: state.token,
          body: { name: `TagGroup ${stamp}` },
        }),
        "create tag group",
      );
      const tag = expectOk(
        await request("/v3/tags", {
          method: "POST",
          token: state.token,
          body: { name: `Tag ${stamp}`, group_id: group.id },
        }),
        "create tag",
      );
      if (tag.group_id !== group.id) throw new Error("tag lost its group");
      const tree = expectOk(
        await request("/v3/tags/tree", { token: state.token }),
        "tag tree",
      );
      const treeGroup = tree.groups.find((item) => item.id === group.id);
      if (treeGroup?.tags?.[0]?.id !== tag.id) throw new Error("tag missing from tree");

      const attached = expectOk(
        await request(`/v3/documents/${state.document}/tags`, {
          method: "PUT",
          token: state.token,
          body: { tag_ids: [tag.id] },
        }),
        "attach document tag",
      );
      if (!attached.tag_ids.includes(tag.id)) throw new Error("document tag not saved");
      const nodes = expectOk(
        await request(
          `/v3/documents/tree?space_id=${encodeURIComponent(state.space)}`,
          { token: state.token },
        ),
        "tagged document tree",
      );
      const node = nodes.items.find((item) => item.document_id === state.document);
      if (!node?.tags?.some((item) => item.id === tag.id)) {
        throw new Error("document tree missing tag");
      }

      const synonymWord = `主词${stamp}`;
      const synonym = expectOk(
        await request("/v3/lexicon/synonyms", {
          method: "POST",
          token: state.token,
          body: { word: synonymWord, child_words: [`别名${stamp}`] },
        }),
        "create synonym",
      );
      const synonyms = expectOk(
        await request(`/v3/lexicon/synonyms?word=${encodeURIComponent(synonymWord)}`, {
          token: state.token,
        }),
        "list synonyms",
      );
      if (synonyms.items[0]?.children?.[0]?.word !== `别名${stamp}`) {
        throw new Error("synonym children lost");
      }
      const term = expectOk(
        await request("/v3/lexicon/terms", {
          method: "POST",
          token: state.token,
          body: { word: `RAG${stamp}`, description: "检索增强生成" },
        }),
        "create industry term",
      );
      const terms = expectOk(
        await request(`/v3/lexicon/terms?word=${encodeURIComponent(`RAG${stamp}`)}`, {
          token: state.token,
        }),
        "list industry terms",
      );
      if (terms.items[0]?.description !== "检索增强生成") {
        throw new Error("industry term description lost");
      }

      for (const [path, id] of [
        ["/v3/lexicon/synonyms", synonym.id],
        ["/v3/lexicon/terms", term.id],
        ["/v3/tag-groups", group.id],
      ]) {
        const removed = await request(`${path}/${encodeURIComponent(id)}`, {
          method: "DELETE",
          token: state.token,
        });
        if (removed.status !== 204) throw new Error(`delete ${path}: HTTP ${removed.status}`);
      }
      return `tag ${tag.name}`;
    }],
    ["api key auth", async () => {
      const created = expectOk(
        await request("/v3/api-keys", {
          method: "POST",
          token: state.token,
          body: { name: `acceptance-${Date.now()}` },
        }),
        "create api key",
      );
      if (typeof created.api_key !== "string" || created.api_key === "") {
        throw new Error("api key missing");
      }
      const me = expectOk(
        await request("/v3/auth/me", { token: created.api_key }),
        "api key me",
      );
      if (me.user?.email === undefined) throw new Error("api key did not resolve a user");
      expectOk(await request("/v3/spaces", { token: created.api_key }), "api key spaces");
      return created.key_prefix;
    }],
    ["space update and archive", async () => {
      const space = expectOk(
        await request("/v3/spaces", {
          method: "POST",
          token: state.token,
          body: { workspace: state.workspace, name: `Archive ${Date.now()}` },
        }),
        "create archive space",
      );
      const renamed = `Renamed ${Date.now()}`;
      const updated = expectOk(
        await request(`/v3/spaces/${space.id}`, {
          method: "PATCH",
          token: state.token,
          body: { name: renamed },
        }),
        "rename space",
      );
      if (updated.name !== renamed) throw new Error("space rename not persisted");
      const removed = await request(`/v3/spaces/${space.id}`, {
        method: "DELETE",
        token: state.token,
      });
      if (removed.status !== 204) throw new Error(`archive space: HTTP ${removed.status}`);
      const listed = expectOk(await request("/v3/spaces", { token: state.token }), "spaces");
      if (listed.items.some((item) => item.id === space.id)) {
        throw new Error("archived space still listed");
      }
      return renamed;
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
