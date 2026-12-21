import type { Page } from '@playwright/test';
import type { DomElement, DomSummary } from '../types.ts';

export interface RawPageDom {
  url: string;
  title: string;
  viewport: { width: number; height: number };
  scroll: { width: number; height: number };
  elements: Array<Partial<DomElement> & { tag: string; visible?: boolean; inViewport?: boolean }>;
  dialogs: string[];
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function emptyDomSummary(url = ''): DomSummary {
  return {
    url,
    title: '',
    viewport: { width: 0, height: 0 },
    scroll: { width: 0, height: 0 },
    elements: [],
    dialogs: [],
    truncated: false,
  };
}

export function buildDomSummary(raw: RawPageDom, options: { maxElements?: number } = {}): DomSummary {
  const maxElements = options.maxElements ?? 120;
  const visible = raw.elements.filter((el) => el.visible !== false);
  const elements: DomElement[] = visible.slice(0, maxElements).map((el) => {
    const mapped: DomElement = {
      tag: el.tag,
      visible: true,
      inViewport: Boolean(el.inViewport),
    };
    if (el.role) mapped.role = el.role;
    if (el.name) mapped.name = truncate(el.name, 120);
    if (el.text) mapped.text = truncate(el.text, 120);
    if (el.type) mapped.type = el.type;
    if (el.rect) {
      mapped.rect = {
        x: Math.round(el.rect.x),
        y: Math.round(el.rect.y),
        width: Math.round(el.rect.width),
        height: Math.round(el.rect.height),
      };
    }
    if (el.disabled) mapped.disabled = true;
    return mapped;
  });

  return {
    url: raw.url,
    title: raw.title,
    viewport: raw.viewport,
    scroll: raw.scroll,
    elements,
    dialogs: raw.dialogs.map((d) => truncate(d, 200)),
    truncated: visible.length > maxElements,
  };
}

export function serializeDomSummary(summary: DomSummary, maxChars = 6000): string {
  const lines: string[] = [
    `Page: ${summary.title || '(untitled)'} (${summary.url})`,
    `Viewport: ${summary.viewport.width}x${summary.viewport.height}; scroll: ${summary.scroll.width}x${summary.scroll.height}`,
  ];
  if (summary.dialogs.length > 0) {
    lines.push(`Dialogs: ${summary.dialogs.map((d) => JSON.stringify(d)).join('; ')}`);
  }
  lines.push(`Elements (${summary.elements.length}${summary.truncated ? '+ truncated' : ''}):`);
  for (const el of summary.elements) {
    const parts = [el.tag];
    if (el.role) parts.push(`role=${JSON.stringify(el.role)}`);
    if (el.name) parts.push(`name=${JSON.stringify(el.name)}`);
    if (el.type) parts.push(`type=${JSON.stringify(el.type)}`);
    if (el.text && el.text !== el.name) parts.push(`text=${JSON.stringify(el.text)}`);
    if (el.disabled) parts.push('disabled');
    parts.push(el.inViewport ? 'inViewport' : 'offViewport');
    if (el.rect) parts.push(`rect=${el.rect.x},${el.rect.y},${el.rect.width}x${el.rect.height}`);
    lines.push(`- ${parts.join(' ')}`);
  }

  const full = lines.join('\n');
  if (full.length <= maxChars) return full;
  return `${full.slice(0, maxChars)}\n[dom summary truncated]`;
}

export async function collectDomSummary(page: Page): Promise<DomSummary> {
  const raw = await page.evaluate(() => {
    const selector = 'a,button,input,select,textarea,[role],[onclick],[contenteditable="true"],dialog,h1,h2,h3,img';
    const nodes = Array.from(document.querySelectorAll(selector));
    const isVisible = (el: Element, rect: DOMRect, style: CSSStyleDeclaration) =>
      style.display !== 'none' &&
      style.visibility !== 'hidden' &&
      style.opacity !== '0' &&
      rect.width > 0 &&
      rect.height > 0;

    const elements = nodes.map((el) => {
      const rect = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      const text = (el.textContent ?? '').trim().replace(/\s+/g, ' ');
      const ariaLabel = el.getAttribute('aria-label') ?? '';
      const alt = el instanceof HTMLImageElement ? el.alt : '';
      const name = ariaLabel || text || el.getAttribute('title') || el.getAttribute('placeholder') || alt || '';
      const input = el instanceof HTMLInputElement || el instanceof HTMLButtonElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement;
      return {
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute('role') || undefined,
        name: name ? name.slice(0, 120) : undefined,
        text: text ? text.slice(0, 120) : undefined,
        type: el.getAttribute('type') || undefined,
        visible: isVisible(el, rect, style),
        inViewport:
          rect.bottom > 0 && rect.right > 0 && rect.top < window.innerHeight && rect.left < window.innerWidth,
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        disabled: input && ('disabled' in el ? el.disabled : false) || el.getAttribute('aria-disabled') === 'true',
      };
    });

    const dialogs = Array.from(document.querySelectorAll('dialog,[role="dialog"],[aria-modal="true"]'))
      .filter((el) => {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return isVisible(el, rect, style);
      })
      .map((el) => (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 200));

    const doc = document.documentElement;
    return {
      url: location.href,
      title: document.title,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      scroll: {
        width: Math.max(doc.scrollWidth, document.body?.scrollWidth ?? 0),
        height: Math.max(doc.scrollHeight, document.body?.scrollHeight ?? 0),
      },
      elements,
      dialogs,
    };
  });

  return buildDomSummary(raw);
}
