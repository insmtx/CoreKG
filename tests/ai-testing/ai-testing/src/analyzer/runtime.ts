import type { Defect, PageEvidence } from '../types.ts';
import { moduleFromUrl } from '../utils/module.ts';
import { shorthandFingerprint } from '../utils/paths.ts';

function stripQuery(url: string): string {
  return url.split(/[?#]/)[0] ?? url;
}

function truncate(text: string, max = 120): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function analyzeRuntime(
  evidence: Pick<PageEvidence, 'console' | 'pageErrors' | 'network' | 'pageUrl' | 'actions' | 'module' | 'steps'>,
): Defect[] {
  const step = evidence.actions.length > 0 ? evidence.actions[evidence.actions.length - 1]! : '页面加载';
  const moduleName = evidence.module ?? moduleFromUrl(evidence.pageUrl);
  const steps =
    evidence.steps && evidence.steps.length > 0
      ? [...evidence.steps]
      : evidence.actions.length > 0
        ? [...evidence.actions]
        : [`打开页面 ${evidence.pageUrl}`];
  const seen = new Set<string>();
  const defects: Defect[] = [];

  const add = (defect: Defect) => {
    if (seen.has(defect.fingerprint)) return;
    seen.add(defect.fingerprint);
    defects.push(defect);
  };

  for (const entry of evidence.console) {
    if (entry.type !== 'error') continue;
    const message = entry.text.trim() || 'unknown console error';
    add({
      id: '',
      fingerprint: shorthandFingerprint('runtime:console', [message]),
      title: `Console 错误：${truncate(message)}`,
      category: 'Runtime',
      severity: 'P1',
      confidence: 1,
      source: 'deterministic',
      module: moduleName,
      page: evidence.pageUrl,
      step,
      steps,
      description: message,
      evidence: {},
      falsePositive: false,
    });
  }

  for (const error of evidence.pageErrors) {
    const message = error.trim() || 'unknown page error';
    add({
      id: '',
      fingerprint: shorthandFingerprint('runtime:pageerror', [message]),
      title: `页面异常：${truncate(message)}`,
      category: 'Runtime',
      severity: 'P1',
      confidence: 1,
      source: 'deterministic',
      module: moduleName,
      page: evidence.pageUrl,
      step,
      steps,
      description: message,
      evidence: {},
      falsePositive: false,
    });
  }

  for (const entry of evidence.network) {
    const method = (entry.method || 'GET').toUpperCase();
    const url = stripQuery(entry.url);
    if (entry.kind === 'response') {
      const status = entry.status ?? 0;
      if (status < 400) continue;
      add({
        id: '',
        fingerprint: shorthandFingerprint('runtime:response', [method, url, String(status)]),
        title: `接口失败：${method} ${url} → ${status}`,
        category: 'Runtime',
        severity: status >= 500 ? 'P1' : 'P2',
        confidence: 1,
        source: 'deterministic',
        module: moduleName,
        page: evidence.pageUrl,
        step,
        steps,
        description: `${method} ${entry.url} 返回 HTTP ${status}`,
        evidence: {},
        falsePositive: false,
      });
      continue;
    }
    const error = (entry.error || 'request failed').trim();
    add({
      id: '',
      fingerprint: shorthandFingerprint('runtime:requestfailed', [method, url, error]),
      title: `请求失败：${method} ${url}（${truncate(error, 60)}）`,
      category: 'Runtime',
      severity: 'P1',
      confidence: 1,
      source: 'deterministic',
      module: moduleName,
      page: evidence.pageUrl,
      step,
      steps,
      description: `${method} ${entry.url} 请求失败：${error}`,
      evidence: {},
      falsePositive: false,
    });
  }

  return defects;
}
