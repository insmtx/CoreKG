import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

export interface LoginConfig {
  enabled: boolean;
  url: string;
  email?: string;
  password?: string;
  domainName: string;
}

export interface InspectorConfig {
  target: {
    baseURL: string;
    storageState?: string;
  };
  api: {
    apiKey?: string;
    domainName: string;
  };
  login: LoginConfig;
  ai: {
    baseURL: string;
    apiKey?: string;
    model?: string;
    timeoutMs: number;
    temperature: number;
    maxTokens?: number;
  };
  runId: string;
  artifactsRoot: string;
  artifactsDir: string;
}

export const DEFAULT_TARGET_URL = 'http://kg.ckeyer.com';
export const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';
export const DEFAULT_TIMEOUT_MS = 60_000;

export const LOGIN_DEFAULTS = {
  url: '/login',
  domainName: 'kg.ckeyer.com',
} as const;

export function packageRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
}

const RUN_ID_PATTERN = /^\d{8}-\d{4}$/;
const defaultRunId = formatRunId();

export function formatRunId(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

export function artifactsDir(env: NodeJS.ProcessEnv = process.env): string {
  return loadConfig({ env }).artifactsDir;
}

export function latestArtifactsDir(options: LoadOptions = {}): string {
  const env = options.env ?? process.env;
  const baseDir = options.baseDir ?? packageRoot();
  const file = readConfigFile(env, baseDir);
  const explicitRunId =
    optionalString(env.AI_TEST_RUN_ID, 'AI_TEST_RUN_ID') ??
    optionalString(file?.data.runId, 'runId');
  const config = loadConfig(options);
  if (explicitRunId) return config.artifactsDir;

  if (fs.existsSync(config.artifactsRoot)) {
    const runs = fs
      .readdirSync(config.artifactsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && RUN_ID_PATTERN.test(entry.name))
      .map((entry) => entry.name)
      .sort();
    if (runs.length > 0) return path.join(config.artifactsRoot, runs[runs.length - 1]);
  }
  return config.artifactsDir;
}

interface ConfigFileData {
  target?: { baseURL?: unknown; storageState?: unknown };
  api?: { apiKey?: unknown; domainName?: unknown };
  login?: {
    enabled?: unknown;
    url?: unknown;
    email?: unknown;
    password?: unknown;
    domainName?: unknown;
  };
  ai?: {
    baseURL?: unknown;
    apiKey?: unknown;
    model?: unknown;
    timeoutMs?: unknown;
    temperature?: unknown;
    maxTokens?: unknown;
  };
  artifactsDir?: unknown;
  runId?: unknown;
}

export interface LoadOptions {
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
  baseDir?: string;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new Error(`Invalid config: ${field} must be a string`);
  const trimmed = value.trim();
  return trimmed || undefined;
}

function optionalNumber(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const numeric = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : Number.NaN;
  if (!Number.isFinite(numeric)) throw new Error(`Invalid config: ${field} must be a number`);
  return numeric;
}

function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
    if (['false', '0', 'no', 'off'].includes(normalized)) return false;
  }
  throw new Error(`Invalid config: ${field} must be a boolean`);
}

function resolvePath(value: string, baseDir: string): string {
  return path.resolve(baseDir, value);
}

function readConfigFile(
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
  baseDir: string,
): { data: ConfigFileData; configDir: string } | null {
  const explicit = optionalString(env.AI_TEST_CONFIG, 'AI_TEST_CONFIG');
  let filePath: string | undefined;

  if (explicit) {
    filePath = path.isAbsolute(explicit) ? explicit : path.resolve(process.cwd(), explicit);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Config file not found: ${filePath}`);
    }
  } else {
    for (const name of [
      'ai-testing.config.local.yml',
      'ai-testing.config.local.yaml',
      'ai-testing.config.yml',
      'ai-testing.config.yaml',
    ]) {
      const candidate = path.join(baseDir, name);
      if (fs.existsSync(candidate)) {
        filePath = candidate;
        break;
      }
    }
  }

  if (!filePath) return null;

  let parsed: unknown;
  try {
    parsed = parseYaml(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to parse config ${filePath}: ${message}`);
  }
  if (parsed === null || parsed === undefined) parsed = {};
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid config ${filePath}: top level must be a mapping`);
  }
  return { data: parsed as ConfigFileData, configDir: path.dirname(filePath) };
}

export function loadConfig(options: LoadOptions = {}): InspectorConfig {
  const env = options.env ?? process.env;
  const baseDir = options.baseDir ?? packageRoot();
  const file = readConfigFile(env, baseDir);
  const fileDir = file?.configDir ?? baseDir;
  const data = file?.data ?? {};
  const yamlTarget = data.target && typeof data.target === 'object' ? data.target : {};
  const yamlApi = data.api && typeof data.api === 'object' ? data.api : {};
  const yamlLogin = data.login && typeof data.login === 'object' ? data.login : {};
  const yamlAi = data.ai && typeof data.ai === 'object' ? data.ai : {};

  const envTarget = optionalString(env.AI_TEST_TARGET_URL, 'AI_TEST_TARGET_URL');
  const envStorage = optionalString(env.AI_TEST_STORAGE_STATE, 'AI_TEST_STORAGE_STATE');
  const envApiKey = optionalString(env.AI_TEST_API_KEY, 'AI_TEST_API_KEY');
  const envDomain = optionalString(env.AI_TEST_DOMAIN_NAME, 'AI_TEST_DOMAIN_NAME');
  const envLoginEnabled = optionalBoolean(env.AI_TEST_LOGIN_ENABLED, 'AI_TEST_LOGIN_ENABLED');
  const envLoginUrl = optionalString(env.AI_TEST_LOGIN_URL, 'AI_TEST_LOGIN_URL');
  const envLoginEmail = optionalString(env.AI_TEST_LOGIN_EMAIL, 'AI_TEST_LOGIN_EMAIL');
  const envLoginPassword = optionalString(env.AI_TEST_LOGIN_PASSWORD, 'AI_TEST_LOGIN_PASSWORD');
  const envLoginDomain = optionalString(env.AI_TEST_LOGIN_DOMAIN_NAME, 'AI_TEST_LOGIN_DOMAIN_NAME');
  const envAiBase = optionalString(env.AI_TEST_OPENAI_BASE_URL, 'AI_TEST_OPENAI_BASE_URL');
  const envAiKey = optionalString(env.AI_TEST_OPENAI_API_KEY, 'AI_TEST_OPENAI_API_KEY');
  const envModel = optionalString(env.AI_TEST_MODEL, 'AI_TEST_MODEL');
  const envTimeout = optionalNumber(env.AI_TEST_OPENAI_TIMEOUT_MS, 'AI_TEST_OPENAI_TIMEOUT_MS');
  const envTemperature = optionalNumber(env.AI_TEST_TEMPERATURE, 'AI_TEST_TEMPERATURE');
  const envMaxTokens = optionalNumber(env.AI_TEST_MAX_TOKENS, 'AI_TEST_MAX_TOKENS');
  const envArtifacts = optionalString(env.AI_TEST_ARTIFACTS_DIR, 'AI_TEST_ARTIFACTS_DIR');
  const envRunId = optionalString(env.AI_TEST_RUN_ID, 'AI_TEST_RUN_ID');

  const yamlBaseURL = optionalString(yamlTarget.baseURL, 'target.baseURL');
  const yamlStorage = optionalString(yamlTarget.storageState, 'target.storageState');
  const yamlApiKey = optionalString(yamlApi.apiKey, 'api.apiKey');
  const yamlDomain = optionalString(yamlApi.domainName, 'api.domainName');
  const yamlLoginEnabled = optionalBoolean(yamlLogin.enabled, 'login.enabled');
  const yamlLoginUrl = optionalString(yamlLogin.url, 'login.url');
  const yamlLoginEmail = optionalString(yamlLogin.email, 'login.email');
  const yamlLoginPassword = optionalString(yamlLogin.password, 'login.password');
  const yamlLoginDomain = optionalString(yamlLogin.domainName, 'login.domainName');
  const yamlAiBase = optionalString(yamlAi.baseURL, 'ai.baseURL');
  const yamlAiKey = optionalString(yamlAi.apiKey, 'ai.apiKey');
  const yamlModel = optionalString(yamlAi.model, 'ai.model');
  const yamlTimeout = optionalNumber(yamlAi.timeoutMs, 'ai.timeoutMs');
  const yamlTemperature = optionalNumber(yamlAi.temperature, 'ai.temperature');
  const yamlMaxTokens = optionalNumber(yamlAi.maxTokens, 'ai.maxTokens');
  const yamlArtifacts = optionalString(data.artifactsDir, 'artifactsDir');
  const yamlRunId = optionalString(data.runId, 'runId');

  const baseURL = envTarget ?? yamlBaseURL ?? DEFAULT_TARGET_URL;
  const storageRaw = envStorage ?? yamlStorage;
  const storageState = storageRaw
    ? resolvePath(storageRaw, envStorage ? process.cwd() : fileDir)
    : undefined;
  const artifactsRaw = envArtifacts ?? yamlArtifacts;
  const resolvedArtifactsRoot = artifactsRaw
    ? resolvePath(artifactsRaw, envArtifacts ? process.cwd() : fileDir)
    : path.join(baseDir, 'artifacts');
  const runId = envRunId ?? yamlRunId ?? defaultRunId;
  if (!RUN_ID_PATTERN.test(runId)) {
    throw new Error('Invalid config: runId must match YYYYMMDD-HHMM');
  }

  let hostDomain: string = LOGIN_DEFAULTS.domainName;
  try {
    hostDomain = new URL(baseURL).hostname || LOGIN_DEFAULTS.domainName;
  } catch {
    // non-URL baseURL: keep default domain
  }
  const domainName = envDomain ?? yamlDomain ?? hostDomain;
  const loginEnabled = envLoginEnabled ?? yamlLoginEnabled ?? false;
  const loginEmail = envLoginEmail ?? yamlLoginEmail;
  const loginPassword = envLoginPassword ?? yamlLoginPassword;
  if (loginEnabled && (!loginEmail || !loginPassword)) {
    throw new Error('Invalid config: login.email and login.password are required when login.enabled is true');
  }

  const apiKey = envApiKey ?? yamlApiKey;
  return {
    target: {
      baseURL,
      ...(storageState ? { storageState } : {}),
    },
    api: {
      ...(apiKey ? { apiKey } : {}),
      domainName,
    },
    login: {
      enabled: loginEnabled,
      url: envLoginUrl ?? yamlLoginUrl ?? LOGIN_DEFAULTS.url,
      ...(loginEmail ? { email: loginEmail } : {}),
      ...(loginPassword ? { password: loginPassword } : {}),
      domainName: envLoginDomain ?? yamlLoginDomain ?? domainName,
    },
    ai: {
      baseURL: envAiBase ?? yamlAiBase ?? DEFAULT_OPENAI_BASE_URL,
      ...(envAiKey ?? yamlAiKey ? { apiKey: envAiKey ?? yamlAiKey } : {}),
      ...(envModel ?? yamlModel ? { model: envModel ?? yamlModel } : {}),
      timeoutMs: envTimeout ?? yamlTimeout ?? DEFAULT_TIMEOUT_MS,
      temperature: envTemperature ?? yamlTemperature ?? 0,
      ...(envMaxTokens ?? yamlMaxTokens ? { maxTokens: envMaxTokens ?? yamlMaxTokens } : {}),
    },
    runId,
    artifactsRoot: resolvedArtifactsRoot,
    artifactsDir: path.join(resolvedArtifactsRoot, runId),
  };
}
