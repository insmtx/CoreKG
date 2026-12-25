import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { createFakeModelServer, embedText } from "./fake-model.mjs";

const dimensions = 1024;
let server;
let baseUrl;

before(async () => {
  server = createFakeModelServer({ dimensions });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe("embedText", () => {
  it("is deterministic, sized and normalized", () => {
    const a = embedText("知识库", dimensions);
    const b = embedText("知识库", dimensions);
    assert.equal(a.length, dimensions);
    assert.deepEqual(a, b);
    const norm = Math.sqrt(a.reduce((sum, value) => sum + value * value, 0));
    assert.ok(Math.abs(norm - 1) < 1e-9);
  });

  it("keeps related text above the retrieval similarity threshold", () => {
    const cosine = (a, b) => a.reduce((sum, value, index) => sum + value * b[index], 0);
    const document = embedText("知识库文档包含检索与问答能力", dimensions);
    const related = embedText("如何检索知识库文档？", dimensions);
    const unrelated = embedText("今天午餐吃什么", dimensions);
    assert.ok(cosine(document, related) > 0.3);
    assert.ok(cosine(document, related) > cosine(document, unrelated));
  });
});

describe("fake model HTTP", () => {
  it("answers embeddings for every input", async () => {
    const response = await fetch(`${baseUrl}/v1/embeddings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "demo", input: ["a", "b"] }),
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.data.length, 2);
    assert.equal(data.data[0].embedding.length, dimensions);
    assert.equal(data.data[1].index, 1);
  });

  it("reranks by score descending", async () => {
    const response = await fetch(`${baseUrl}/v1/rerank`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "知识库", documents: ["无关内容", "知识库文档"], top_n: 2 }),
    });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.results[0].index, 1);
    assert.ok(data.results[0].relevance_score >= data.results[1].relevance_score);
  });

  it("streams chat until DONE", async () => {
    const response = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "demo", messages: [], stream: true }),
    });
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.ok(text.includes('"content"'));
    assert.ok(text.trimEnd().endsWith("data: [DONE]"));
  });

  it("returns a non-streaming chat answer", async () => {
    const response = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "demo", messages: [] }),
    });
    const data = await response.json();
    assert.equal(data.choices[0].message.role, "assistant");
    assert.ok(data.choices[0].message.content.length > 0);
  });

  it("answers a lexicon import prompt with JSON synonym groups", async () => {
    const response = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "demo",
        messages: [
          { role: "system", content: "你是同义词抽取助手。只输出 JSON 数组。" },
          { role: "user", content: "税: tax, tariff\n知识库：文档库、资料库" },
        ],
      }),
    });
    const data = await response.json();
    assert.deepEqual(JSON.parse(data.choices[0].message.content), [
      { word: "税", child_words: ["tax", "tariff"] },
      { word: "知识库", child_words: ["文档库", "资料库"] },
    ]);
  });

  it("answers tab and space separated lexicon rows from files", async () => {
    const response = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "demo",
        messages: [
          { role: "system", content: "你是同义词抽取助手。只输出 JSON 数组。" },
          { role: "user", content: "知识库\t文档库\t资料库\n税 税收 税款" },
        ],
      }),
    });
    const data = await response.json();
    assert.deepEqual(JSON.parse(data.choices[0].message.content), [
      { word: "知识库", child_words: ["文档库", "资料库"] },
      { word: "税", child_words: ["税收", "税款"] },
    ]);
  });

  it("answers an industry term extraction prompt", async () => {
    const response = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "demo",
        messages: [
          { role: "system", content: "你是行业术语抽取助手。只输出 JSON 数组。" },
          { role: "user", content: "税\ttax\n知识库,文档与资料库\n\n无分隔符\n空字段, " },
        ],
      }),
    });
    const data = await response.json();
    assert.deepEqual(JSON.parse(data.choices[0].message.content), [
      { word: "税", description: "tax" },
      { word: "知识库", description: "文档与资料库" },
    ]);
  });

  it("answers a tag extraction prompt", async () => {
    const response = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "demo",
        messages: [
          { role: "system", content: "你是标签抽取助手。只输出 JSON 数组。" },
          { role: "user", content: "领域\t知识管理\n语言,中文" },
        ],
      }),
    });
    const data = await response.json();
    assert.deepEqual(JSON.parse(data.choices[0].message.content), [
      { group: "领域", name: "知识管理" },
      { group: "语言", name: "中文" },
    ]);
  });

  it("answers a QA pair extraction prompt", async () => {
    const response = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "demo",
        messages: [
          { role: "system", content: "你是问答对抽取助手。只输出 JSON 数组。" },
          { role: "user", content: "什么是知识库：存储文档的系统\n如何导入,上传文件即可" },
        ],
      }),
    });
    const data = await response.json();
    assert.deepEqual(JSON.parse(data.choices[0].message.content), [
      { question: "什么是知识库", answer: "存储文档的系统" },
      { question: "如何导入", answer: "上传文件即可" },
    ]);
  });

  it("answers a graph triple extraction prompt", async () => {
    const response = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "demo",
        messages: [
          { role: "system", content: "你是图谱三元组抽取助手。只输出 JSON 数组。" },
          {
            role: "user",
            content: "知识库\t系统\t包含\t文档\t资料\n知识库,系统,关联,问答,功能\n字段不足,系统",
          },
        ],
      }),
    });
    const data = await response.json();
    assert.deepEqual(JSON.parse(data.choices[0].message.content), [
      {
        subject: "知识库",
        subject_class: "系统",
        relation: "包含",
        object: "文档",
        object_class: "资料",
      },
      {
        subject: "知识库",
        subject_class: "系统",
        relation: "关联",
        object: "问答",
        object_class: "功能",
      },
    ]);
  });

  it("answers an Excel prompt with a SELECT over the given table", async () => {
    const response = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "demo",
        messages: [
          { role: "system", content: "只输出一条 PostgreSQL SELECT 语句" },
          {
            role: "user",
            content: '表结构:\ncreate table excel_data_1 (row_no bigint, "c1" text);',
          },
        ],
      }),
    });
    const data = await response.json();
    assert.match(data.choices[0].message.content, /^SELECT \* FROM excel_data_1 LIMIT 50;$/);
  });
});
