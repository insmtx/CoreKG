import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { VisionAnalyzer, createAnalyzerFromEnv } from '../../src/analyzer/visionAnalyzer.ts';
import type { VisionProvider } from '../../src/providers/openaiCompatible.ts';
import type { PageEvidence } from '../../src/types.ts';

function evidence(overrides: Partial<PageEvidence> = {}): PageEvidence {
  return {
    checkpoint: '登录成功页',
    pageUrl: 'https://preprod.example.com/dashboard',
    title: '工作台',
    expected: ['页面显示用户工作台', '登录弹窗已经关闭'],
    screenshotPath: undefined,
    domSummary: {
      url: 'https://preprod.example.com/dashboard',
      title: '工作台',
      viewport: { width: 1280, height: 800 },
      scroll: { width: 1280, height: 800 },
      elements: [{ tag: 'button', name: '保存', text: '保存', visible: true, inViewport: true }],
      dialogs: [],
      truncated: false,
    },
    ariaSnapshot: '- button "保存"',
    actions: ['点击登录'],
    console: [],
    pageErrors: [],
    network: [],
    timestamp: new Date().toISOString(),
    ...overrides,
  };
}

test('VisionAnalyzer 将 expected/DOM/日志/截图交给 provider 并解析缺陷', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-inspector-va-'));
  const screenshotPath = path.join(dir, 'shot.png');
  fs.writeFileSync(screenshotPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  let receivedPrompt = '';
  let receivedImage: string | undefined;
  const provider: VisionProvider = {
    complete: async (input) => {
      receivedPrompt = input.prompt;
      receivedImage = input.imageDataUrl;
      return '```json\n[{"title":"保存按钮被遮挡","category":"UI","severity":"P1","confidence":0.92,"description":"弹窗遮挡"}]\n```';
    },
  };

  const analyzer = new VisionAnalyzer(provider);
  const result = await analyzer.analyze(evidence({ screenshotPath }), {
    testSlug: 'test-slug',
    evidence: { screenshot: 'screenshots/a.png' },
  });

  expect(result.skipped).toBeFalsy();
  expect(result.defects).toHaveLength(1);
  expect(result.defects[0]).toMatchObject({
    title: '保存按钮被遮挡',
    source: 'ai',
    confidence: 0.92,
    module: '/dashboard',
    steps: ['点击登录'],
    evidence: { screenshot: 'screenshots/a.png' },
  });
  expect(receivedPrompt).toContain('页面显示用户工作台');
  expect(receivedPrompt).toContain('登录弹窗已经关闭');
  expect(receivedPrompt).toContain('button');
  expect(receivedPrompt).toContain('点击登录');
  expect(receivedPrompt).toContain('所在模块：/dashboard');
  expect(receivedImage).toMatch(/^data:image\/png;base64,/);
});

test('VisionAnalyzer 缺少 provider、provider 抛错或返回非 JSON 时不崩溃', async () => {
  const skipped = await new VisionAnalyzer(null).analyze(evidence());
  expect(skipped.skipped).toBe(true);
  expect(skipped.defects).toEqual([]);

  const broken: VisionProvider = { complete: async () => { throw new Error('network down'); } };
  const failed = await new VisionAnalyzer(broken).analyze(evidence());
  expect(failed.skipped).toBe(true);
  expect(failed.reason).toContain('network down');
  expect(failed.defects).toEqual([]);

  const garbage: VisionProvider = { complete: async () => 'I cannot analyze this' };
  const malformed = await new VisionAnalyzer(garbage).analyze(evidence());
  expect(malformed.defects).toEqual([]);
  expect(malformed.skipped).toBeFalsy();
});

test('createAnalyzerFromEnv 在缺少 key/model 时保持跳过而非报错', async () => {
  const analyzer = createAnalyzerFromEnv({});
  const result = await analyzer.analyze(evidence());
  expect(result.skipped).toBe(true);
  expect(result.reason).toMatch(/not configured/i);
});
