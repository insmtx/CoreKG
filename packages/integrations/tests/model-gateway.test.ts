import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ModelDriverError, OpenAiCompatibleDriver } from "../src/model-gateway/openai-compatible.js";

interface Captured {
  path: string;
  body: Record<string, unknown>;
  authorization: string | undefined;
}

let server: Server;
let origin: string;
let baseUrl: string;
const captured: Captured[] = [];

async function failure(promise: Promise<unknown>): Promise<ModelDriverError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ModelDriverError);
    return error as ModelDriverError;
  }
  throw new Error("expected the call to reject");
}

beforeAll(async () => {
  server = createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk) => {
      raw += chunk;
    });
    request.on("end", () => {
      const body = raw === "" ? {} : (JSON.parse(raw) as Record<string, unknown>);
      captured.push({
        path: request.url ?? "",
        body,
        authorization: request.headers.authorization,
      });
      const reply = (status: number, payload: unknown): void => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(payload));
      };
      const path = request.url ?? "";

      if (path.startsWith("/slow")) {
        setTimeout(() => reply(200, { choices: [{ message: { content: "late" } }] }), 500);
        return;
      }
      if (path === "/v1/stream/chat/completions") {
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n');
        response.write('data: {"choices":[{"delta":{"content":" there"}}]}\n\n');
        response.write('data: {"usage":{"completion_tokens":5}}\n\n');
        response.end("data: [DONE]\n\n");
        return;
      }
      switch (path) {
        case "/v1/chat/completions":
          reply(200, {
            choices: [{ message: { content: "hi there" } }],
            usage: { prompt_tokens: 7, completion_tokens: 3 },
          });
          return;
        case "/v1/tools/chat/completions":
          reply(200, {
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: "call-1",
                      type: "function",
                      function: {
                        name: "search_knowledge",
                        arguments: '{"query":"退货"}',
                      },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 9, completion_tokens: 4 },
          });
          return;
        case "/v1/bad-tools/chat/completions":
          reply(200, {
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: "call-1",
                      type: "function",
                      function: {
                        name: "search_knowledge",
                        arguments: "{invalid",
                      },
                    },
                  ],
                },
              },
            ],
          });
          return;
        case "/v1/embeddings":
          reply(200, {
            data: [
              { index: 1, embedding: [0.3, 0.4] },
              { index: 0, embedding: [0.1, 0.2] },
            ],
          });
          return;
        case "/v1/empty/embeddings":
          reply(200, { data: [{ index: 0 }] });
          return;
        case "/v1/rerank":
          reply(200, {
            results: [
              { index: 1, relevance_score: 0.9 },
              { index: 0, score: 0.1 },
            ],
          });
          return;
        case "/v1/limited/chat/completions":
          reply(429, { error: "slow down" });
          return;
        case "/v1/broken/chat/completions":
          reply(503, { error: "upstream down" });
          return;
        default:
          reply(404, { error: "not found" });
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  baseUrl = `${origin}/v1`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error === undefined ? resolve() : reject(error))),
  );
});

beforeEach(() => {
  captured.length = 0;
});

describe("openai compatible chat", () => {
  it("sends the openai chat shape and reads usage", async () => {
    const driver = new OpenAiCompatibleDriver({ timeoutMs: 1_000 });
    const result = await driver.chat({
      baseUrl,
      apiKey: "secret-key",
      model: "gpt-test",
      messages: [{ role: "user", content: "hello" }],
      temperature: 0.2,
      maxTokens: 128,
    });

    expect(result).toEqual({ content: "hi there", tokensIn: 7, tokensOut: 3 });
    expect(captured[0]!.path).toBe("/v1/chat/completions");
    expect(captured[0]!.authorization).toBe("Bearer secret-key");
    expect(captured[0]!.body).toMatchObject({
      model: "gpt-test",
      messages: [{ role: "user", content: "hello" }],
      temperature: 0.2,
      max_tokens: 128,
    });
    expect(captured[0]!.body).not.toHaveProperty("enable_thinking");
  });

  it("forwards model settings with openai parameter names", async () => {
    const driver = new OpenAiCompatibleDriver({ timeoutMs: 1_000 });
    await driver.chat({
      baseUrl,
      apiKey: "secret-key",
      model: "qwen3.8-flash",
      messages: [{ role: "user", content: "hello" }],
      settings: {
        topP: 0.95,
        frequencyPenalty: 0.1,
        presencePenalty: 0,
        enable_thinking: false,
        model: "override",
      },
    });

    expect(captured[0]!.body).toMatchObject({
      model: "qwen3.8-flash",
      top_p: 0.95,
      frequency_penalty: 0.1,
      presence_penalty: 0,
      enable_thinking: false,
    });
  });

  it("sends tools and parses tool calls", async () => {
    const driver = new OpenAiCompatibleDriver({ timeoutMs: 1_000 });
    const result = await driver.chatTools({
      baseUrl: `${origin}/v1/tools`,
      apiKey: "secret-key",
      model: "gpt-test",
      messages: [
        { role: "user", content: "退货政策？" },
        {
          role: "assistant",
          content: "",
          toolCalls: [
            { id: "prev-1", name: "search_knowledge", arguments: { query: "旧问题" } },
          ],
        },
        {
          role: "tool",
          content: "旧结果",
          toolCallId: "prev-1",
          toolName: "search_knowledge",
        },
      ],
      tools: [
        {
          name: "search_knowledge",
          description: "检索知识库",
          parameters: { type: "object", properties: { query: { type: "string" } } },
        },
      ],
    });

    expect(result).toEqual({
      content: "",
      toolCalls: [
        { id: "call-1", name: "search_knowledge", arguments: { query: "退货" } },
      ],
      tokensIn: 9,
      tokensOut: 4,
    });
    expect(captured[0]!.path).toBe("/v1/tools/chat/completions");
    expect(captured[0]!.body).toMatchObject({
      model: "gpt-test",
      tool_choice: "auto",
      tools: [
        {
          type: "function",
          function: { name: "search_knowledge", description: "检索知识库" },
        },
      ],
      messages: [
        { role: "user", content: "退货政策？" },
        {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "prev-1",
              type: "function",
              function: { name: "search_knowledge", arguments: '{"query":"旧问题"}' },
            },
          ],
        },
        {
          role: "tool",
          tool_call_id: "prev-1",
          content: "旧结果",
          name: "search_knowledge",
        },
      ],
    });
  });

  it("rejects invalid tool arguments", async () => {
    const driver = new OpenAiCompatibleDriver({ timeoutMs: 1_000 });
    const error = await failure(
      driver.chatTools({
        baseUrl: `${origin}/v1/bad-tools`,
        apiKey: "secret-key",
        model: "gpt-test",
        messages: [{ role: "user", content: "hello" }],
        tools: [],
      }),
    );

    expect(error.message).toBe("model returned invalid tool arguments");
    expect(error.retryable).toBe(true);
  });

  it("marks 429 and 5xx as retryable", async () => {
    const driver = new OpenAiCompatibleDriver({ timeoutMs: 1_000 });
    const input = { model: "m", messages: [{ role: "user" as const, content: "x" }], apiKey: "k" };

    const limited = await failure(driver.chat({ ...input, baseUrl: `${origin}/v1/limited` }));
    expect(limited.retryable).toBe(true);

    const broken = await failure(driver.chat({ ...input, baseUrl: `${origin}/v1/broken` }));
    expect(broken.retryable).toBe(true);
  });

  it("times out and reports a retryable error", async () => {
    const driver = new OpenAiCompatibleDriver({ timeoutMs: 50 });
    const error = await failure(
      driver.chat({
        baseUrl: `${origin}/slow`,
        apiKey: "k",
        model: "m",
        messages: [{ role: "user", content: "x" }],
      }),
    );
    expect(error.retryable).toBe(true);
  });

  it("streams chat deltas and stops at [DONE]", async () => {
    const driver = new OpenAiCompatibleDriver({ timeoutMs: 1_000 });
    const chunks: Array<{ delta: string; tokensOut: number | null }> = [];
    for await (const chunk of driver.chatStream({
      baseUrl: `${origin}/v1/stream`,
      apiKey: "k",
      model: "gpt-test",
      messages: [{ role: "user", content: "hello" }],
    })) {
      chunks.push(chunk);
    }

    expect(chunks).toEqual([
      { delta: "hi", tokensOut: null },
      { delta: " there", tokensOut: null },
      { delta: "", tokensOut: 5 },
    ]);
    expect(captured[0]!.path).toBe("/v1/stream/chat/completions");
    expect(captured[0]!.body).toMatchObject({ stream: true, model: "gpt-test" });
  });
});

describe("openai compatible embeddings", () => {
  it("keeps the response order by index", async () => {
    const driver = new OpenAiCompatibleDriver({ timeoutMs: 1_000 });
    const vectors = await driver.embed({
      baseUrl,
      apiKey: "k",
      model: "embed-test",
      texts: ["a", "b"],
    });

    expect(vectors).toEqual([
      [0.1, 0.2],
      [0.3, 0.4],
    ]);
    expect(captured[0]!.body).toMatchObject({ model: "embed-test", input: ["a", "b"] });
  });

  it("rejects a response with a missing vector", async () => {
    const driver = new OpenAiCompatibleDriver({ timeoutMs: 1_000 });
    await expect(
      driver.embed({
        baseUrl: `${origin}/v1/empty`,
        apiKey: "k",
        model: "embed-test",
        texts: ["a"],
      }),
    ).rejects.toThrow(/missing embedding/i);
  });
});

describe("openai compatible rerank", () => {
  it("accepts score or relevance_score and keeps the upstream order", async () => {
    const driver = new OpenAiCompatibleDriver({ timeoutMs: 1_000 });
    const results = await driver.rerank({
      baseUrl,
      apiKey: "k",
      model: "rerank-test",
      query: "q",
      documents: ["a", "b"],
      topN: 2,
    });

    expect(results).toEqual([
      { index: 1, score: 0.9 },
      { index: 0, score: 0.1 },
    ]);
    expect(captured[0]!.body).toMatchObject({
      model: "rerank-test",
      query: "q",
      documents: ["a", "b"],
      top_n: 2,
    });
  });
});
