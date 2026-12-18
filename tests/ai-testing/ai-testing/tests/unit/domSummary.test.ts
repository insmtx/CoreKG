import { test, expect } from '@playwright/test';
import { buildDomSummary, serializeDomSummary } from '../../src/capture/domSummary.ts';
import type { RawPageDom } from '../../src/capture/domSummary.ts';

function raw(overrides: Partial<RawPageDom> = {}): RawPageDom {
  return {
    url: 'https://preprod.example.com/',
    title: '首页',
    viewport: { width: 1280, height: 800 },
    scroll: { width: 1280, height: 1600 },
    elements: [
      {
        tag: 'button',
        role: 'button',
        name: '保存',
        text: '保存',
        visible: true,
        inViewport: true,
        rect: { x: 10, y: 20, width: 80, height: 32 },
      },
      {
        tag: 'div',
        text: '隐藏节点',
        visible: false,
        inViewport: false,
      },
    ],
    dialogs: ['确认删除？'],
    ...overrides,
  };
}

test('buildDomSummary 只保留可见元素、截断文本并标记 truncated', () => {
  const many = Array.from({ length: 5 }, (_, i) => ({
    tag: 'button',
    name: `按钮${i}`,
    text: 'x'.repeat(500),
    visible: true,
    inViewport: i < 2,
  }));
  const summary = buildDomSummary(raw({ elements: many, dialogs: ['d'.repeat(500)] }), { maxElements: 3 });

  expect(summary.elements).toHaveLength(3);
  expect(summary.truncated).toBe(true);
  expect(summary.elements[0]!.text!.length).toBeLessThanOrEqual(120);
  expect(summary.dialogs[0]!.length).toBeLessThanOrEqual(200);
});

test('buildDomSummary 过滤不可见元素', () => {
  const summary = buildDomSummary(raw());
  expect(summary.elements).toHaveLength(1);
  expect(summary.elements[0]!.name).toBe('保存');
  expect(summary.truncated).toBe(false);
});

test('serializeDomSummary 限制长度并保留关键信息', () => {
  const summary = buildDomSummary(raw({ elements: Array.from({ length: 50 }, (_, i) => ({
    tag: 'button', name: `n${i}`.repeat(20), text: 'text'.repeat(50), visible: true, inViewport: true,
  })) }));
  const text = serializeDomSummary(summary, 400);
  expect(text.length).toBeLessThanOrEqual(440);
  expect(text).toContain('[dom summary truncated]');
  expect(text).toContain('首页');
});
