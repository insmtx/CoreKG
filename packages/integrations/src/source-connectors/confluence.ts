import {
  assertAuthRef,
  assertConnectorUrl,
  confluenceAuthHeader,
  defaultTransport,
  escapeQuoted,
  getJsonWith,
  INVALID_UPSTREAM,
  joinUrl,
  stripHtml,
  textOf,
} from "./http.js";
import {
  INVALID_CONFIG,
  boundedLimit,
  configObject,
  cursorObject,
  optionalString,
  requiredString,
  type SourceConnector,
  type SourceItem,
  type SourceTransport,
} from "./types.js";

interface ConfluenceConfig {
  baseUrl: string;
  tokenRef: string;
  email: string | undefined;
  spaceKey: string | undefined;
  cql: string | undefined;
  auth: Record<string, string>;
}

function confluenceConfigOf(config: unknown): ConfluenceConfig {
  const value = configObject(config);
  const baseUrl = assertConnectorUrl(requiredString(value, "base_url")).toString();
  const tokenRef = assertAuthRef(value, "token_ref");
  const email = optionalString(value, "email");
  const spaceKey = optionalString(value, "space_key");
  const cql = optionalString(value, "cql");
  return {
    baseUrl,
    tokenRef,
    email,
    spaceKey,
    cql,
    auth: confluenceAuthHeader(tokenRef, email),
  };
}

export function createConfluenceSourceConnector(
  transport: SourceTransport = defaultTransport(),
): SourceConnector {
  return {
    type: "confluence",
    validateConfig(config: unknown): void {
      confluenceConfigOf(config);
    },
    async list(input) {
      const config = confluenceConfigOf(input.config);
      const cursor = cursorObject(input.cursor);
      const start =
        typeof cursor.start === "number" &&
        Number.isInteger(cursor.start) &&
        cursor.start >= 0
          ? cursor.start
          : 0;
      const since =
        typeof cursor.since === "string" && cursor.since !== "" ? cursor.since : undefined;
      const max =
        typeof cursor.max === "string" && cursor.max !== "" ? cursor.max : undefined;
      const pageLimit = boundedLimit(input.limit, 100);
      const clauses = [config.cql === undefined ? "type = page" : `(${config.cql})`];
      if (config.spaceKey !== undefined) {
        clauses.push(`space = "${escapeQuoted(config.spaceKey)}"`);
      }
      if (since !== undefined) {
        clauses.push(`lastmodified >= "${escapeQuoted(since)}"`);
      }
      const url = joinUrl(config.baseUrl, "rest/api/content/search");
      url.searchParams.set("cql", `${clauses.join(" and ")} order by lastmodified asc`);
      url.searchParams.set("limit", String(pageLimit));
      url.searchParams.set("start", String(start));
      url.searchParams.set("expand", "body.storage,version");
      const json = await getJsonWith(transport, url.toString(), {
        method: "GET",
        headers: config.auth,
      });
      const results = resultsOf(json);
      let maxUpdated = max;
      const items: SourceItem[] = results.map((raw, index) => {
        const page = recordOf(raw, index);
        const id = page.id;
        if (typeof id !== "string" && typeof id !== "number") {
          throw INVALID_CONFIG(`item_${index}_missing_id`);
        }
        if (typeof id === "string" && id === "") {
          throw INVALID_CONFIG(`item_${index}_missing_id`);
        }
        const version = objectOrEmpty(page.version);
        const when = typeof version.when === "string" ? version.when : undefined;
        if (when !== undefined && (maxUpdated === undefined || when > maxUpdated)) {
          maxUpdated = when;
        }
        const title = typeof page.title === "string" ? page.title : String(id);
        const bodyRecord = nested(page, "body");
        const storageRecord = bodyRecord === undefined ? undefined : nested(bodyRecord, "storage");
        const storage = textOf(storageRecord?.value);
        const body = stripHtml(storage);
        const revision =
          when ??
          (version.number === undefined || version.number === null
            ? undefined
            : String(version.number));
        return {
          externalId: String(id),
          title,
          mimeType: "text/plain",
          ...(revision === undefined ? {} : { revision }),
          content: body === "" ? title : body,
        };
      });
      const links = objectOrEmpty(jsonLinks(json));
      const hasNext =
        results.length > 0 &&
        (typeof links.next === "string" || results.length >= pageLimit);
      if (hasNext) {
        return {
          items,
          nextCursor: {
            start: start + results.length,
            ...(since === undefined ? {} : { since }),
            ...(maxUpdated === undefined ? {} : { max: maxUpdated }),
          },
          exhausted: false,
        };
      }
      const finalSince = maxUpdated ?? since;
      return {
        items,
        nextCursor: finalSince === undefined ? null : { since: finalSince },
        exhausted: true,
      };
    },
    async fetch(item) {
      if (item.content === undefined) {
        throw INVALID_CONFIG("confluence_item_content_required");
      }
      return {
        bytes: Buffer.from(item.content, "utf8"),
        mime: item.mimeType ?? "text/plain",
        ...(item.revision === undefined ? {} : { revision: item.revision }),
      };
    },
  };
}

function resultsOf(json: unknown): unknown[] {
  if (typeof json !== "object" || json === null) {
    throw INVALID_UPSTREAM("response_items_missing");
  }
  const results = (json as Record<string, unknown>).results;
  if (!Array.isArray(results)) {
    throw INVALID_UPSTREAM("response_items_missing");
  }
  return results;
}

function recordOf(raw: unknown, index: number): Record<string, unknown> {
  if (typeof raw !== "object" || raw === null) {
    throw INVALID_UPSTREAM(`item_${index}_must_be_object`);
  }
  return raw as Record<string, unknown>;
}

function objectOrEmpty(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

function jsonLinks(json: unknown): unknown {
  return objectOrEmpty(json)._links;
}

function nested(value: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
  const next = value[key];
  return typeof next === "object" && next !== null
    ? (next as Record<string, unknown>)
    : undefined;
}

export const confluenceSourceConnector = createConfluenceSourceConnector();
