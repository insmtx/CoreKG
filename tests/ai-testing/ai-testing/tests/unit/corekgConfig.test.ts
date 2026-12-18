import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_TARGET_URL,
  formatRunId,
  latestArtifactsDir,
  loadConfig,
} from '../../src/config.ts';

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'corekg-config-'));
}

test('默认配置指向 http://kg.ckeyer.com 且 CoreKG 登录/API 参数有默认值', () => {
  const dir = tempDir();
  const config = loadConfig({ env: { AI_TEST_RUN_ID: '20261217-1030' }, baseDir: dir });

  expect(DEFAULT_TARGET_URL).toBe('http://kg.ckeyer.com');
  expect(config.target.baseURL).toBe('http://kg.ckeyer.com');
  expect(config.api).toEqual({ domainName: 'kg.ckeyer.com' });
  expect(config.login).toEqual({
    enabled: false,
    url: '/login',
    domainName: 'kg.ckeyer.com',
  });
  expect(config.ai.baseURL).toBe('https://api.openai.com/v1');
  expect(config.runId).toBe('20261217-1030');
  expect(config.artifactsDir).toBe(path.join(dir, 'artifacts', '20261217-1030'));
});

test('formatRunId 生成 YYYYMMDD-HHMM', () => {
  expect(formatRunId(new Date(2026, 11, 17, 9, 5))).toBe('20261217-0905');
});

test('YAML 支持 apiKey、登录凭据、目标站点和大模型参数，相对路径按配置文件目录解析', () => {
  const dir = tempDir();
  const configFile = path.join(dir, 'kg.yml');
  fs.writeFileSync(
    configFile,
    [
      'target:',
      '  baseURL: http://example.test:8080',
      '  storageState: .auth/session.json',
      'api:',
      '  apiKey: bootstrap-key',
      '  domainName: example.test',
      'login:',
      '  enabled: true',
      '  url: /login',
      '  email: admin@example.test',
      '  password: "secret-123"',
      'ai:',
      '  baseURL: https://llm.example.com/v1',
      '  apiKey: yaml-key',
      '  model: vision-1',
      '  timeoutMs: 12000',
      '  temperature: 0.2',
      '  maxTokens: 1024',
      'artifactsDir: out/evidence',
    ].join('\n'),
  );

  const config = loadConfig({
    env: { AI_TEST_CONFIG: configFile, AI_TEST_RUN_ID: '20261217-1100' },
    baseDir: dir,
  });

  expect(config.target.baseURL).toBe('http://example.test:8080');
  expect(config.target.storageState).toBe(path.join(dir, '.auth/session.json'));
  expect(config.api).toEqual({ apiKey: 'bootstrap-key', domainName: 'example.test' });
  expect(config.login).toEqual({
    enabled: true,
    url: '/login',
    email: 'admin@example.test',
    password: 'secret-123',
    domainName: 'example.test',
  });
  expect(config.ai).toEqual({
    baseURL: 'https://llm.example.com/v1',
    apiKey: 'yaml-key',
    model: 'vision-1',
    timeoutMs: 12000,
    temperature: 0.2,
    maxTokens: 1024,
  });
  expect(config.artifactsDir).toBe(path.join(dir, 'out/evidence', '20261217-1100'));
});

test('环境变量覆盖 YAML，自动发现 ai-testing.config.yml', () => {
  const dir = tempDir();
  fs.writeFileSync(
    path.join(dir, 'ai-testing.config.yml'),
    [
      'target:',
      '  baseURL: http://yaml.example.test',
      'api:',
      '  apiKey: yaml-key',
      '  domainName: yaml.test',
    ].join('\n'),
  );

  const config = loadConfig({
    env: {
      AI_TEST_TARGET_URL: 'http://env.example.test',
      AI_TEST_API_KEY: 'env-key',
      AI_TEST_DOMAIN_NAME: 'env.test',
      AI_TEST_LOGIN_ENABLED: 'true',
      AI_TEST_LOGIN_EMAIL: 'user@test.local',
      AI_TEST_LOGIN_PASSWORD: 'password-1',
      AI_TEST_OPENAI_API_KEY: 'ai-key',
      AI_TEST_MODEL: 'vision-2',
      AI_TEST_RUN_ID: '20261217-1200',
    },
    baseDir: dir,
  });

  expect(config.target.baseURL).toBe('http://env.example.test');
  expect(config.api).toEqual({ apiKey: 'env-key', domainName: 'env.test' });
  expect(config.login).toMatchObject({
    enabled: true,
    email: 'user@test.local',
    password: 'password-1',
    domainName: 'env.test',
  });
  expect(config.ai.apiKey).toBe('ai-key');
  expect(config.ai.model).toBe('vision-2');
});


test('自动发现 ai-testing.config.local.yml 并优先于普通配置', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'ai-testing.config.yml'), 'api:\n  apiKey: base-key\n');
  fs.writeFileSync(
    path.join(dir, 'ai-testing.config.local.yml'),
    'api:\n  apiKey: local-key\n  domainName: local.test\n',
  );
  const config = loadConfig({ env: { AI_TEST_RUN_ID: '20261217-1230' }, baseDir: dir });
  expect(config.api).toEqual({ apiKey: 'local-key', domainName: 'local.test' });
});

test('启用登录但缺少邮箱或密码、YAML 语法错误、缺失显式配置时明确报错', () => {
  const dir = tempDir();
  const invalid = path.join(dir, 'invalid-login.yml');
  fs.writeFileSync(invalid, 'login:\n  enabled: true\n  email: a@b.test\n');
  expect(() => loadConfig({ env: { AI_TEST_CONFIG: invalid }, baseDir: dir })).toThrow(/login\.password/);

  expect(() => loadConfig({ env: { AI_TEST_CONFIG: path.join(dir, 'missing.yml') }, baseDir: dir })).toThrow(
    /Config file not found/,
  );

  const broken = path.join(dir, 'broken.yml');
  fs.writeFileSync(broken, 'target: [unclosed');
  expect(() => loadConfig({ env: { AI_TEST_CONFIG: broken }, baseDir: dir })).toThrow(/Failed to parse config/);
});

test('latestArtifactsDir 支持显式 runId 或选择最新轮次', () => {
  const dir = tempDir();
  const outRoot = path.join(dir, 'runs');
  fs.mkdirSync(path.join(outRoot, '20261217-0900'), { recursive: true });
  fs.mkdirSync(path.join(outRoot, '20261218-1800'), { recursive: true });
  fs.mkdirSync(path.join(outRoot, 'not-a-run'), { recursive: true });
  const baseEnv = { AI_TEST_ARTIFACTS_DIR: outRoot, AI_TEST_RUN_ID: '20261217-0900' };

  expect(latestArtifactsDir({ env: baseEnv, baseDir: dir })).toBe(path.join(outRoot, '20261217-0900'));
  const withoutRunId: Record<string, string> = { ...baseEnv };
  delete withoutRunId.AI_TEST_RUN_ID;
  expect(latestArtifactsDir({ env: withoutRunId, baseDir: dir })).toBe(path.join(outRoot, '20261218-1800'));
});
