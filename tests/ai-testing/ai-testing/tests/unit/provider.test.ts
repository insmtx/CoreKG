import { test, expect } from '@playwright/test';
import { OpenAICompatibleProvider } from '../../src/providers/openaiCompatible.ts';

test('OpenAICompatibleProvider 发送标准 chat completions 请求并返回文本', async () => {
  let capturedUrl = '';
  let capturedInit: RequestInit | undefined;
  const provider = new OpenAICompatibleProvider({
    baseURL: 'https://ai.example.com/v1/',
    apiKey: 'secret-key',
    model: 'vision-model',
    fetchImpl: async (url, init) => {
      capturedUrl = String(url);
      capturedInit = init;
      return new Response(
        JSON.stringify({ choices: [{ message: { content: 'hello' } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  });

  const text = await provider.complete({
    prompt: '请分析',
    imageDataUrl: 'data:image/png;base64,AAAA',
  });

  expect(text).toBe('hello');
  expect(capturedUrl).toBe('https://ai.example.com/v1/chat/completions');
  const headers = capturedInit!.headers as Record<string, string>;
  expect(headers.Authorization).toBe('Bearer secret-key');
  const body = JSON.parse(String(capturedInit!.body));
  expect(body.model).toBe('vision-model');
  const userContent = body.messages[1].content;
  expect(userContent).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ type: 'text', text: '请分析' }),
      expect.objectContaining({ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }),
    ]),
  );
});

test('OpenAICompatibleProvider 透传 temperature 与 maxTokens', async () => {
  let capturedBody: { temperature?: unknown; max_tokens?: unknown } | undefined;
  const provider = new OpenAICompatibleProvider({
    baseURL: 'https://ai.example.com/v1',
    apiKey: 'k',
    model: 'm',
    temperature: 0.3,
    maxTokens: 512,
    fetchImpl: async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: '[]' } }] }), { status: 200 });
    },
  });
  await provider.complete({ prompt: 'x' });
  expect(capturedBody?.temperature).toBe(0.3);
  expect(capturedBody?.max_tokens).toBe(512);
});

test('OpenAICompatibleProvider 对非 2xx 与超时抛错，不泄露 key', async () => {
  const failing = new OpenAICompatibleProvider({
    baseURL: 'https://ai.example.com/v1',
    apiKey: 'super-secret',
    model: 'm',
    fetchImpl: async () => new Response('bad', { status: 401 }),
  });
  await expect(failing.complete({ prompt: 'x' })).rejects.toThrow(/HTTP 401/);
  await expect(failing.complete({ prompt: 'x' })).rejects.not.toThrow(/super-secret/);

  const slow = new OpenAICompatibleProvider({
    baseURL: 'https://ai.example.com/v1',
    apiKey: 'k',
    model: 'm',
    timeoutMs: 20,
    fetchImpl: async (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      }),
  });
  await expect(slow.complete({ prompt: 'x' })).rejects.toThrow(/timeout/i);
});
