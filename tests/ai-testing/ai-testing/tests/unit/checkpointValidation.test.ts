import { test, expect } from '@playwright/test';
import { validateCheckpointOptions } from '../../src/capture/checkpoint.ts';

test('validateCheckpointOptions 要求 name 与非空 expected', () => {
  expect(() => validateCheckpointOptions({ name: '登录成功', expected: ['页面显示工作台'] })).not.toThrow();
  expect(() => validateCheckpointOptions({ name: '', expected: ['x'] })).toThrow(/name/);
  expect(() => validateCheckpointOptions({ name: 'x', expected: [] })).toThrow(/expected/);
  expect(() => validateCheckpointOptions({ name: 'x', expected: ['  '] })).toThrow(/expected/);
});
