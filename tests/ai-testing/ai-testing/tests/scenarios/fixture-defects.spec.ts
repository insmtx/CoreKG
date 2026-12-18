import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '../../src/browser/fixtures.ts';
import { aiCheckpoint } from '../../src/capture/checkpoint.ts';
import { artifactsDir, loadConfig } from '../../src/config.ts';

const fixtureUrl = new URL('../fixtures/defect-page.html', import.meta.url).href;
const hasAiProvider = Boolean(loadConfig().ai.apiKey && loadConfig().ai.model);

test('本地缺陷夹具：确定性检查捕获 Console 异常并保存截图证据', async ({ page }) => {
  await page.goto(fixtureUrl);
  const result = await aiCheckpoint(page, {
    name: '缺陷夹具页初始状态',
    module: '本地缺陷夹具页',
    steps: ['打开本地缺陷夹具页 defect-page.html'],
    expected: ['保存按钮清晰可见且未被遮挡', '页面内容不溢出视口'],
    analyze: false,
  });

  expect(result.aiSkipped).toBe(false);
  expect(result.deterministicDefects.some((d) => d.category === 'Runtime' && d.title.includes('Console'))).toBe(true);
  expect(result.screenshotPath).toBeTruthy();
  expect(fs.existsSync(path.join(artifactsDir(), result.screenshotPath!))).toBe(true);
});

test('aiCheckpoint 拒绝空 expected 列表', async ({ page }) => {
  await page.setContent('<button>ok</button>');
  await expect(aiCheckpoint(page, { name: '空预期', expected: [] })).rejects.toThrow(/expected/);
});

test('本地缺陷夹具：AI 识别典型视觉/交互缺陷', async ({ page }) => {
  test.skip(!hasAiProvider, '未配置 AI provider（AI_TEST_OPENAI_API_KEY / AI_TEST_MODEL）');
  await page.goto(fixtureUrl);
  const result = await aiCheckpoint(page, {
    name: '缺陷夹具页 AI 检查',
    module: '本地缺陷夹具页',
    steps: ['打开本地缺陷夹具页 defect-page.html'],
    expected: [
      '保存按钮清晰可见且未被其他元素遮挡',
      '页面文字与弹窗不应超出视口或被截断',
      '缺失图片不应破坏页面布局',
    ],
  });

  expect(result.aiSkipped).toBe(false);
  expect(result.aiDefects.length).toBeGreaterThan(0);
  for (const defect of result.aiDefects) {
    expect(defect.source).toBe('ai');
    expect(defect.confidence).toBeGreaterThanOrEqual(0);
    expect(defect.confidence).toBeLessThanOrEqual(1);
    expect(defect.evidence.screenshot).toBeTruthy();
  }
});
