import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  resetRawDefects,
  appendDefects,
  aggregateDefects,
  writeDefectsReport,
} from '../../src/reporter/defectStore.ts';
import { saveFalsePositive } from '../../src/reporter/falsePositives.ts';
import type { Defect } from '../../src/types.ts';

function defect(overrides: Partial<Defect> = {}): Defect {
  return {
    id: '',
    fingerprint: 'fp-1',
    title: '按钮被遮挡',
    category: 'UI',
    severity: 'P1',
    confidence: 0.9,
    source: 'ai',
    module: '设置页',
    page: '/settings',
    step: '点击保存',
    steps: ['打开设置页', '点击保存'],
    description: '弹窗盖住保存按钮',
    evidence: {},
    falsePositive: false,
    testSlug: 'settings-test',
    recordedAt: '2026-12-16T10:00:00.000Z',
    ...overrides,
  };
}

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ai-inspector-reporter-'));
}

test('aggregateDefects 聚合 JSONL、去重、稳定编号并忽略坏行', () => {
  const dir = tempDir();
  resetRawDefects(dir);
  appendDefects(
    [
      defect(),
      defect({ recordedAt: '2026-12-16T10:01:00.000Z', confidence: 0.95 }),
      defect({
        fingerprint: 'fp-2',
        title: '接口 500',
        category: 'Runtime',
        source: 'deterministic',
        confidence: 1,
        recordedAt: '2026-12-16T10:02:00.000Z',
      }),
    ],
    dir,
  );
  fs.appendFileSync(path.join(dir, 'reports', 'raw-defects.jsonl'), '{broken json\n');

  const aggregated = aggregateDefects(dir);
  expect(aggregated).toHaveLength(2);
  expect(aggregated[0]).toMatchObject({
    id: 'BUG-001',
    fingerprint: 'fp-1',
    confidence: 0.95,
    module: '设置页',
    steps: ['打开设置页', '点击保存'],
  });
  expect(aggregated[1]).toMatchObject({ id: 'BUG-002', fingerprint: 'fp-2' });
});

test('saveFalsePositive 标记误报并写入 defects.json', () => {
  const dir = tempDir();
  resetRawDefects(dir);
  appendDefects([defect()], dir);
  const written = writeDefectsReport(dir);
  expect(written).toHaveLength(1);

  saveFalsePositive(dir, { fingerprint: 'fp-1', defectId: 'BUG-001' }, '设计如此');
  const report = JSON.parse(fs.readFileSync(path.join(dir, 'reports', 'defects.json'), 'utf8'));

  expect(report.defects[0]).toMatchObject({ id: 'BUG-001', falsePositive: true });
  const marks = JSON.parse(fs.readFileSync(path.join(dir, 'reports', 'false-positives.json'), 'utf8'));
  expect(marks['fp-1']).toMatchObject({ note: '设计如此', defectId: 'BUG-001' });
});

test('aggregateDefects 补充 logs 路径、裁剪不存在的 trace', () => {
  const dir = tempDir();
  resetRawDefects(dir);
  fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'logs', 'settings-test.json'), '{}');
  fs.mkdirSync(path.join(dir, 'traces', 't1'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'traces', 't1', 'trace.zip'), 'zip');

  appendDefects(
    [
      defect({ evidence: { trace: 'traces/t1/trace.zip' } }),
      defect({
        fingerprint: 'fp-2',
        evidence: { trace: 'traces/missing/trace.zip', screenshot: 'screenshots/missing.png' },
      }),
    ],
    dir,
  );

  const aggregated = aggregateDefects(dir);
  expect(aggregated[0]!.evidence).toMatchObject({
    logs: 'logs/settings-test.json',
    trace: 'traces/t1/trace.zip',
  });
  expect(aggregated[1]!.evidence.trace).toBeUndefined();
  expect(aggregated[1]!.evidence.screenshot).toBeUndefined();
});
