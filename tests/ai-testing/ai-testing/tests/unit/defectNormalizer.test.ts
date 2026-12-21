import { test, expect } from '@playwright/test';
import { parseModelResponse, normalizeModelDefects } from '../../src/analyzer/normalize.ts';

test('parseModelResponse 支持纯 JSON、fenced JSON 与对象包裹', () => {
  expect(parseModelResponse('[{"title":"A"}]')).toEqual([{ title: 'A' }]);
  expect(parseModelResponse('分析如下：\n```json\n{"defects":[{"title":"B"}]}\n```')).toEqual([{ title: 'B' }]);
  expect(parseModelResponse('not json')).toEqual([]);
});

test('normalizeModelDefects 规范化字段、clamp confidence、去重并保留误报标记接口', () => {
  const defects = normalizeModelDefects(
    [
      {
        title: '按钮被遮挡',
        category: 'ui',
        severity: 'p1',
        confidence: 1.7,
        description: '弹窗盖住了保存按钮',
        suggestion: '增加滚动',
        module: '设置页',
        step: '点击保存',
        steps: ['打开设置页', '点击保存'],
      },
      {
        title: '按钮被遮挡',
        category: 'UI',
        severity: 'P1',
        confidence: 0.8,
      },
      { title: '接口报错', category: 'weird', severity: 'P9', confidence: 'abc' },
      { category: 'UI' },
    ],
    {
      page: '/settings',
      module: '设置页',
      step: '默认步骤',
      steps: ['进入设置页', '点击默认按钮'],
      evidence: { screenshot: 'screenshots/a.png' },
    },
  );

  expect(defects).toHaveLength(2);
  expect(defects[0]).toMatchObject({
    title: '按钮被遮挡',
    category: 'UI',
    severity: 'P1',
    confidence: 1,
    source: 'ai',
    module: '设置页',
    page: '/settings',
    step: '点击保存',
    steps: ['打开设置页', '点击保存'],
    evidence: { screenshot: 'screenshots/a.png' },
    falsePositive: false,
  });
  expect(defects[1]).toMatchObject({
    category: 'UI',
    severity: 'P3',
    confidence: 0.5,
    module: '设置页',
    step: '默认步骤',
    steps: ['进入设置页', '点击默认按钮'],
  });
  expect(defects[0]!.fingerprint).toMatch(/^ai:/);
  expect(normalizeModelDefects([{ title: 'A', confidence: -2 }], { page: '/' })[0]!.confidence).toBe(0);
});

test('normalizeModelDefects 对相同输入生成稳定指纹', () => {
  const a = normalizeModelDefects([{ title: 'X', category: 'UI' }], { page: '/p', step: 's' });
  const b = normalizeModelDefects([{ title: 'X', category: 'UI' }], { page: '/p', step: 's' });
  expect(a[0]!.fingerprint).toBe(b[0]!.fingerprint);
});
