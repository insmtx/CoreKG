import type { ConsoleEntry, NetworkEntry } from '../types.ts';

export type PageEventHandler = (payload: unknown) => void;

export interface PageLike {
  on(event: string, handler: PageEventHandler): unknown;
  off(event: string, handler: PageEventHandler): unknown;
}

interface ConsoleMessageLike {
  type(): string;
  text(): string;
}

interface RequestLike {
  method(): string;
  url(): string;
}

interface ResponseLike {
  request(): RequestLike;
  url(): string;
  status(): number;
}

interface FailedRequestLike {
  method(): string;
  url(): string;
  failure(): { errorText?: string } | null;
}

export interface CollectorSnapshot {
  actions: string[];
  console: ConsoleEntry[];
  pageErrors: string[];
  network: NetworkEntry[];
}

export class PageCollector {
  private readonly page: PageLike;
  private readonly handlers: Array<{ event: string; handler: PageEventHandler }> = [];
  private attached = false;
  private consoleEntries: ConsoleEntry[] = [];
  private errorEntries: string[] = [];
  private networkEntries: NetworkEntry[] = [];
  private actionEntries: string[] = [];

  constructor(page: PageLike) {
    this.page = page;
  }

  attach(): void {
    if (this.attached) return;
    this.attached = true;

    const onConsole = (payload: unknown) => {
      const message = payload as ConsoleMessageLike;
      this.consoleEntries.push({ type: String(message.type()), text: String(message.text()) });
    };
    const onPageError = (error: unknown) => {
      this.errorEntries.push(error instanceof Error ? error.message : String(error));
    };
    const onResponse = (payload: unknown) => {
      const response = payload as ResponseLike;
      this.networkEntries.push({
        kind: 'response',
        method: String(response.request().method()),
        url: String(response.url()),
        status: Number(response.status()),
      });
    };
    const onRequestFailed = (payload: unknown) => {
      const request = payload as FailedRequestLike;
      this.networkEntries.push({
        kind: 'failed',
        method: String(request.method()),
        url: String(request.url()),
        error: String(request.failure()?.errorText ?? 'request failed'),
      });
    };

    this.bind('console', onConsole);
    this.bind('pageerror', onPageError);
    this.bind('response', onResponse);
    this.bind('requestfailed', onRequestFailed);
  }

  detach(): void {
    if (!this.attached) return;
    for (const { event, handler } of this.handlers) {
      this.page.off(event, handler);
    }
    this.handlers.length = 0;
    this.attached = false;
  }

  recordAction(action: string): void {
    const trimmed = action.trim();
    if (trimmed) this.actionEntries.push(trimmed);
  }

  snapshot(): CollectorSnapshot {
    return {
      actions: [...this.actionEntries],
      console: [...this.consoleEntries],
      pageErrors: [...this.errorEntries],
      network: [...this.networkEntries],
    };
  }

  private bind(event: string, handler: PageEventHandler): void {
    this.page.on(event, handler);
    this.handlers.push({ event, handler });
  }
}
