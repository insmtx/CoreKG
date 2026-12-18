import { test, expect } from '@playwright/test';
import { PageCollector } from '../../src/capture/collector.ts';
import type { PageLike } from '../../src/capture/collector.ts';

class FakePage implements PageLike {
  handlers = new Map<string, Array<(payload: unknown) => void>>();
  on(event: string, handler: (payload: unknown) => void): void {
    const list = this.handlers.get(event) ?? [];
    list.push(handler);
    this.handlers.set(event, list);
  }
  off(event: string, handler: (payload: unknown) => void): void {
    this.handlers.set(event, (this.handlers.get(event) ?? []).filter((h) => h !== handler));
  }
  emit(event: string, payload?: unknown): void {
    for (const handler of this.handlers.get(event) ?? []) handler(payload);
  }
}

test('PageCollector 采集 console、pageerror、网络与动作，detach 后停止采集', () => {
  const page = new FakePage();
  const collector = new PageCollector(page);
  collector.attach();

  collector.recordAction('点击保存');
  page.emit('console', { type: () => 'error', text: () => 'boom' });
  page.emit('pageerror', new Error('crash'));
  page.emit('response', {
    url: () => 'https://x.test/api',
    status: () => 500,
    request: () => ({ method: () => 'GET' }),
  });
  page.emit('requestfailed', {
    url: () => 'https://x.test/img.png',
    method: () => 'GET',
    failure: () => ({ errorText: 'net::ERR_FAILED' }),
  });

  const snapshot = collector.snapshot();
  expect(snapshot.actions).toEqual(['点击保存']);
  expect(snapshot.console).toEqual([{ type: 'error', text: 'boom' }]);
  expect(snapshot.pageErrors).toEqual(['crash']);
  expect(snapshot.network).toHaveLength(2);
  expect(snapshot.network[0]).toMatchObject({ kind: 'response', method: 'GET', status: 500 });
  expect(snapshot.network[1]).toMatchObject({ kind: 'failed', error: 'net::ERR_FAILED' });

  collector.detach();
  page.emit('console', { type: () => 'error', text: () => 'after detach' });
  expect(collector.snapshot().console).toHaveLength(1);
});
