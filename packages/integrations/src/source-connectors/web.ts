import { AppError, assertPublicHttpUrl } from "@corekg/framework";
import {
  configObject,
  optionalInteger,
  requiredString,
  type SourceConnector,
  type SourceItem,
} from "./types.js";

const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 30_000;

/** Fetches only public http(s) URLs; every redirect hop is revalidated. */
export async function fetchPublicUrl(
  value: string,
): Promise<{ bytes: Buffer; mime: string; finalUrl: string }> {
  let current = assertPublicHttpUrl(value).toString();
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetch(current, {
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (isRedirect(response.status)) {
      const location = response.headers.get("location");
      if (location === null || location === "") {
        throw new AppError("source_fetch_failed", 502, "redirect_without_location");
      }
      current = assertPublicHttpUrl(new URL(location, current).toString()).toString();
      continue;
    }
    if (!response.ok) {
      throw new AppError("source_fetch_failed", 502, `upstream_status_${response.status}`);
    }
    const mime = (response.headers.get("content-type") ?? "text/html")
      .split(";")[0]!
      .trim();
    return {
      bytes: Buffer.from(await response.arrayBuffer()),
      mime,
      finalUrl: current,
    };
  }
  throw new AppError("source_fetch_failed", 502, "too_many_redirects");
}

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function extractLinks(html: string, base: URL, sameOriginOnly: boolean): string[] {
  const links = new Set<string>();
  const pattern = /href\s*=\s*["']([^"'#]+)["']/gi;
  for (const match of html.matchAll(pattern)) {
    const raw = match[1]?.trim();
    if (raw === undefined || raw === "" || raw.startsWith("mailto:")) {
      continue;
    }
    try {
      const url = new URL(raw, base);
      if (url.protocol !== "http:" && url.protocol !== "https:") {
        continue;
      }
      if (sameOriginOnly && url.origin !== base.origin) {
        continue;
      }
      assertPublicHttpUrl(url.toString());
      links.add(url.toString());
    } catch {
      // Skip malformed or private links; the rest of the page still syncs.
    }
  }
  return [...links];
}

export const webSourceConnector: SourceConnector = {
  type: "web",
  validateConfig(config: unknown): void {
    const value = configObject(config);
    const url = requiredString(value, "url");
    assertPublicHttpUrl(url);
    const depth = optionalInteger(value, "max_depth") ?? 0;
    if (depth < 0 || depth > 1) {
      throw new AppError("invalid_argument", 400, "max_depth_must_be_0_or_1");
    }
  },
  async list(input) {
    const value = configObject(input.config);
    const url = requiredString(value, "url");
    const depth = optionalInteger(value, "max_depth") ?? 0;
    const page = await fetchPublicUrl(url);
    const base = new URL(page.finalUrl);
    const items: SourceItem[] = [
      { externalId: page.finalUrl, title: base.pathname, url: page.finalUrl, mimeType: page.mime },
    ];
    if (depth === 1) {
      for (const link of extractLinks(page.bytes.toString("utf8"), base, true)) {
        if (link === page.finalUrl) {
          continue;
        }
        items.push({ externalId: link, title: new URL(link).pathname, url: link });
      }
    }
    return { items, nextCursor: null, exhausted: true };
  },
  async fetch(item) {
    if (item.content !== undefined) {
      return { bytes: Buffer.from(item.content, "utf8"), mime: item.mimeType ?? "text/plain" };
    }
    if (item.url === undefined) {
      throw new AppError("invalid_argument", 400, "web_item_url_required");
    }
    const page = await fetchPublicUrl(item.url);
    return { bytes: page.bytes, mime: page.mime };
  },
};
