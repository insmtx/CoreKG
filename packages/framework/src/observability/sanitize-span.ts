import type { ReadableSpan, SpanExporter } from "@opentelemetry/sdk-trace";

type ExportCallback = Parameters<SpanExporter["export"]>[1];

const URL_ATTRIBUTES = ["url.full", "http.url"] as const;

/** Removes query strings from span attributes before they leave the process. */
export function sanitizeSpan(span: ReadableSpan): void {
  delete span.attributes["url.query"];
  for (const key of URL_ATTRIBUTES) {
    const value = span.attributes[key];
    if (typeof value === "string") {
      span.attributes[key] = stripQuery(value);
    }
  }
}

function stripQuery(value: string): string {
  const query = value.indexOf("?");
  if (query === -1) {
    return value;
  }
  const fragment = value.indexOf("#", query);
  return value.slice(0, query) + (fragment === -1 ? "" : value.slice(fragment));
}

export class SanitizingSpanExporter implements SpanExporter {
  constructor(private readonly inner: SpanExporter) {}

  export(spans: ReadableSpan[], resultCallback: ExportCallback): void {
    for (const span of spans) {
      sanitizeSpan(span);
    }
    this.inner.export(spans, resultCallback);
  }

  shutdown(): Promise<void> {
    return this.inner.shutdown();
  }

  forceFlush(): Promise<void> {
    return this.inner.forceFlush?.() ?? Promise.resolve();
  }
}
