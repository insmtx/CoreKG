import { test, expect } from '@playwright/test';
import { analyzeRuntime } from '../../src/analyzer/runtime.ts';
import type { PageEvidence } from '../../src/types.ts';

function evidence(overrides: Partial<PageEvidence> = {}): PageEvidence {
  return {
    pageUrl: 'https://preprod.example.com/settings',
    title: '设置',
    expected: ['保存成功'],
    domSummary: {
      url: 'https://preprod.example.com/settings',
      title: '设置',
      viewport: { width: 1280, height: 800 },
      scroll: { width: 1280, height: 800 },
      elements: [],
      dialogs: [],
      truncated: false,
    },
    actions: ['点击保存'],
    console: [],
    pageErrors: [],
    network: [],
    timestamp: new Date().toISOString(),
    ...overrides,
  };
}

test('console error、pageerror、4xx/5xx、requestfailed 生成确定性 Runtime 缺陷', () => {
  const defects = analyzeRuntime(
    evidence({
      console: [{ type: 'error', text: 'Uncaught TypeError: boom' }],
      pageErrors: ['ReferenceError: x is not defined'],
      network: [
        { kind: 'response', method: 'GET', url: 'https://preprod.example.com/api/a?token=1', status: 500 },
        { kind: 'response', method: 'POST', url: 'https://preprod.example.com/api/b', status: 404 },
        { kind: 'failed', method: 'GET', url: 'https://preprod.example.com/api/c?x=1', error: 'net::ERR_FAILED' },
      ],
    }),
  );

  expect(defects).toHaveLength(5);
  for (const defect of defects) {
    expect(defect.category).toBe('Runtime');
    expect(defect.source).toBe('deterministic');
    expect(defect.confidence).toBe(1);
    expect(defect.falsePositive).toBe(false);
    expect(defect.fingerprint).toContain('runtime:');
    expect(defect.module).toBe('/settings');
    expect(defect.steps).toEqual(['点击保存']);
  }
  const titles = defects.map((d) => d.title).join('\n');
  expect(titles).toContain('500');
  expect(titles).toContain('404');
  expect(titles).toContain('Console');
  expect(titles).toContain('页面异常');
  expect(titles).toContain('请求失败');
});

test('良性事件与重复事件被忽略或去重', () => {
  const defects = analyzeRuntime(
    evidence({
      console: [
        { type: 'log', text: 'hello' },
        { type: 'warning', text: 'deprecated' },
        { type: 'error', text: 'same error' },
        { type: 'error', text: 'same error' },
      ],
      network: [
        { kind: 'response', method: 'GET', url: 'https://preprod.example.com/api/ok', status: 200 },
        { kind: 'response', method: 'GET', url: 'https://preprod.example.com/api/redirect', status: 302 },
      ],
    }),
  );

  expect(defects).toHaveLength(1);
  expect(defects[0]!.title).toContain('same error');
});

test('确定性缺陷携带来源模块与复现操作步骤', () => {
  const defects = analyzeRuntime(
    evidence({
      pageUrl: 'https://preprod.example.com/templates?view=assets',
      module: '我的资产',
      steps: ['进入「我的资产」页', '点击素材卡片打开抽屉'],
      console: [{ type: 'error', text: 'asset drawer error' }],
    }),
  );
  expect(defects).toHaveLength(1);
  expect(defects[0]).toMatchObject({
    module: '我的资产',
    steps: ['进入「我的资产」页', '点击素材卡片打开抽屉'],
  });
});

test('query string 不参与接口失败指纹', () => {
  const a = analyzeRuntime(
    evidence({ network: [{ kind: 'response', method: 'GET', url: 'https://x.test/api?t=1', status: 500 }] }),
  );
  const b = analyzeRuntime(
    evidence({ network: [{ kind: 'response', method: 'GET', url: 'https://x.test/api?t=2', status: 500 }] }),
  );
  expect(a[0]!.fingerprint).toBe(b[0]!.fingerprint);
});
