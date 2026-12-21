/**
 * Offline OpenAI-compatible model server for the demo stack.
 * Zero dependencies: deterministic embeddings, lexical rerank, canned chat.
 */
import { createHash } from "node:crypto";
import { createServer } from "node:http";

/** Deterministic unit vector; the same text and size always give the same vector. */
export function embedText(text, dimensions = 1024) {
  const values = new Array(dimensions);
  let block = 0;
  let offset = 0;
  let bytes = Buffer.alloc(0);
  let norm = 0;
  for (let i = 0; i < dimensions; i += 1) {
    if (offset + 4 > bytes.length) {
      bytes = createHash("sha256").update(`${text}\u0000${block}`).digest();
      block += 1;
      offset = 0;
    }
    const value = bytes.readInt32BE(offset) / 0x80000000;
    values[i] = value;
    norm += value * value;
    offset += 4;
  }
  const length = Math.sqrt(norm) || 1;
  return values.map((value) => value / length);
}

const CHAT_REPLY = "根据提供的资料，答案是：这是离线演示环境的固定回答。";

export function createFakeModelServer(options = {}) {
  const dimensions = options.dimensions ?? 1024;

  return createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk) => {
      raw += chunk;
    });
    request.on("end", () => {
      const url = request.url ?? "/";
      let body = {};
      try {
        body = raw === "" ? {} : JSON.parse(raw);
      } catch {
        sendJson(response, 400, { error: { message: "invalid JSON" } });
        return;
      }

      if (request.method === "GET" && url === "/healthz") {
        response.writeHead(200, { "content-type": "text/plain" });
        response.end("ok");
        return;
      }
      if (request.method !== "POST") {
        sendJson(response, 404, { error: { message: "not found" } });
        return;
      }
      if (url === "/v1/embeddings") {
        const inputs = Array.isArray(body.input) ? body.input : [String(body.input ?? "")];
        sendJson(response, 200, {
          object: "list",
          model: body.model ?? "demo",
          data: inputs.map((text, index) => ({
            object: "embedding",
            index,
            embedding: embedText(text, dimensions),
          })),
          usage: { prompt_tokens: inputs.length, total_tokens: inputs.length },
        });
        return;
      }
      if (url === "/v1/rerank") {
        const query = String(body.query ?? "");
        const documents = Array.isArray(body.documents) ? body.documents : [];
        const topN = Number.isInteger(body.top_n) ? body.top_n : documents.length;
        const results = documents
          .map((document, index) => ({ index, relevance_score: overlap(query, String(document)) }))
          .sort((a, b) => b.relevance_score - a.relevance_score || a.index - b.index)
          .slice(0, Math.max(topN, 0));
        sendJson(response, 200, { model: body.model ?? "demo", results });
        return;
      }
      if (url === "/v1/chat/completions") {
        const content = replyFor(body.messages);
        const tokens = content.length;
        if (body.stream === true) {
          streamChat(response, content, tokens);
          return;
        }
        sendJson(response, 200, {
          id: "chatcmpl-fake",
          object: "chat.completion",
          model: body.model ?? "demo",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: tokens, total_tokens: tokens + 1 },
        });
        return;
      }
      sendJson(response, 404, { error: { message: "not found" } });
    });
  });
}

/** The Excel QA prompt asks for one SELECT; answer with a valid one for the demo. */
function replyFor(messages) {
  const text = Array.isArray(messages)
    ? messages.map((message) => String(message?.content ?? "")).join("\n")
    : "";
  if (text.includes("只输出一条 PostgreSQL SELECT")) {
    const table = /create table\s+("?[A-Za-z0-9_]+"?)/i.exec(text)?.[1];
    if (table !== undefined) {
      return `SELECT * FROM ${table} LIMIT 50;`;
    }
  }
  const extraction = extractionReply(messages);
  if (extraction !== null) return extraction;
  const synonyms = synonymReply(messages);
  if (synonyms !== null) return synonyms;
  return CHAT_REPLY;
}

function promptParts(messages) {
  if (!Array.isArray(messages)) return null;
  const system = messages
    .filter((message) => message?.role === "system")
    .map((message) => String(message?.content ?? ""))
    .join("\n");
  const user = [...messages].reverse().find((message) => message?.role === "user");
  return { system, content: String(user?.content ?? "") };
}

function pairRows(content, keys) {
  const rows = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "") continue;
    const index = line.search(/[:：\t,，]/);
    if (index < 0) continue;
    const first = line.slice(0, index).trim();
    const second = line.slice(index + 1).trim();
    if (first === "" || second === "") continue;
    rows.push({ [keys[0]]: first, [keys[1]]: second });
  }
  return rows;
}

/** Smart import extractors each describe one row format; parse them offline. */
function extractionReply(messages) {
  const parts = promptParts(messages);
  if (parts === null) return null;
  const { system, content } = parts;
  if (system.includes("行业术语抽取助手")) {
    return JSON.stringify(pairRows(content, ["word", "description"]));
  }
  if (system.includes("标签抽取助手")) {
    return JSON.stringify(pairRows(content, ["group", "name"]));
  }
  if (system.includes("问答对抽取助手")) {
    return JSON.stringify(pairRows(content, ["question", "answer"]));
  }
  if (system.includes("图谱三元组抽取助手")) {
    const triples = [];
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line === "") continue;
      const fields = line.split(/[\t,，|｜]/).map((value) => value.trim());
      if (fields.length !== 5 || fields.some((value) => value === "")) continue;
      triples.push({
        subject: fields[0],
        subject_class: fields[1],
        relation: fields[2],
        object: fields[3],
        object_class: fields[4],
      });
    }
    return JSON.stringify(triples);
  }
  return null;
}

/** Lexicon import asks for synonym groups; parse one group per line for offline demos. */
function synonymReply(messages) {
  if (!Array.isArray(messages)) return null;
  const system = messages
    .filter((message) => message?.role === "system")
    .map((message) => String(message?.content ?? ""))
    .join("\n");
  if (!system.includes("同义词抽取助手")) return null;
  const user = [...messages].reverse().find((message) => message?.role === "user");
  const groups = [];
  for (const rawLine of String(user?.content ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "") continue;
    const colon = line.search(/[:：]/);
    if (colon >= 0) {
      const word = line.slice(0, colon).trim();
      const children = line
        .slice(colon + 1)
        .split(/[\s,，、;；|]+/)
        .map((value) => value.trim())
        .filter((value) => value !== "");
      if (word !== "" && children.length > 0) groups.push({ word, child_words: children });
      continue;
    }
    const parts = line
      .split(/[\s,，、;；|]+/)
      .map((value) => value.trim())
      .filter((value) => value !== "");
    if (parts.length > 1) groups.push({ word: parts[0], child_words: parts.slice(1) });
  }
  return JSON.stringify(groups);
}

function streamChat(response, content, tokens) {
  response.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  const pieces = [...content];
  let index = 0;
  const timer = setInterval(() => {
    if (index < pieces.length) {
      const choice = { index: 0, delta: { content: pieces[index] }, finish_reason: null };
      response.write(`data: ${JSON.stringify({ choices: [choice] })}\n\n`);
      index += 1;
      return;
    }
    clearInterval(timer);
    response.write(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { completion_tokens: tokens } })}\n\n`,
    );
    response.write("data: [DONE]\n\n");
    response.end();
  }, 20);
  response.on("close", () => clearInterval(timer));
}

function overlap(query, document) {
  if (query === "" || document === "") return 0;
  let hits = 0;
  for (const char of new Set(query)) {
    if (document.includes(char)) hits += 1;
  }
  return hits / new Set(query).size;
}

function sendJson(response, status, payload) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(payload));
}

const isMain = process.argv[1]?.endsWith("fake-model.mjs") ?? false;
if (isMain) {
  const port = Number(process.env.PORT ?? 8080);
  createFakeModelServer({ dimensions: Number(process.env.FAKE_MODEL_DIMENSIONS ?? 1024) }).listen(
    port,
    () => {
      console.log(`fake model listening on ${port}`);
    },
  );
}
