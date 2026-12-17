import {
  assertAuthRef,
  assertConnectorUrl,
  defaultTransport,
  getJsonWith,
  INVALID_UPSTREAM,
  joinUrl,
  stripHtml,
  tokenHeader,
} from "./http.js";
import {
  INVALID_CONFIG,
  boundedLimit,
  configObject,
  cursorObject,
  optionalString,
  type SourceConnector,
  type SourceItem,
  type SourceTransport,
} from "./types.js";

interface GmailConfig {
  baseUrl: string;
  tokenRef: string;
  userId: string;
  query: string | undefined;
  auth: Record<string, string>;
}

function gmailConfigOf(config: unknown): GmailConfig {
  const value = configObject(config);
  const baseUrl = assertConnectorUrl(
    optionalString(value, "base_url") ?? "https://gmail.googleapis.com",
  ).toString();
  const tokenRef = assertAuthRef(value, "token_ref");
  const userId = optionalString(value, "user_id") ?? "me";
  const query = optionalString(value, "query");
  return { baseUrl, tokenRef, userId, query, auth: tokenHeader(tokenRef) };
}

export function createGmailSourceConnector(
  transport: SourceTransport = defaultTransport(),
): SourceConnector {
  return {
    type: "gmail",
    validateConfig(config: unknown): void {
      gmailConfigOf(config);
    },
    async list(input) {
      const config = gmailConfigOf(input.config);
      const cursor = cursorObject(input.cursor);
      const pageToken =
        typeof cursor.pageToken === "string" && cursor.pageToken !== ""
          ? cursor.pageToken
          : undefined;
      const pageLimit = boundedLimit(input.limit, 100);
      const url = joinUrl(
        config.baseUrl,
        `gmail/v1/users/${encodeURIComponent(config.userId)}/messages`,
      );
      url.searchParams.set("maxResults", String(pageLimit));
      if (pageToken !== undefined) {
        url.searchParams.set("pageToken", pageToken);
      }
      if (config.query !== undefined) {
        url.searchParams.set("q", config.query);
      }
      const json = await getJsonWith(transport, url.toString(), {
        method: "GET",
        headers: config.auth,
      });
      if (typeof json !== "object" || json === null) {
        throw INVALID_UPSTREAM("response_messages_missing");
      }
      const rawMessages = (json as Record<string, unknown>).messages;
      const messages = rawMessages === undefined ? [] : rawMessages;
      if (!Array.isArray(messages)) {
        throw INVALID_UPSTREAM("response_messages_missing");
      }
      const detailBase = joinUrl(
        config.baseUrl,
        `gmail/v1/users/${encodeURIComponent(config.userId)}/messages`,
      ).toString();
      const items: SourceItem[] = messages.map((raw, index) => {
        if (typeof raw !== "object" || raw === null) {
          throw INVALID_UPSTREAM(`item_${index}_must_be_object`);
        }
        const message = raw as Record<string, unknown>;
        if (typeof message.id !== "string" || message.id === "") {
          throw INVALID_CONFIG(`item_${index}_missing_id`);
        }
        const detailUrl = new URL(
          encodeURIComponent(message.id),
          `${detailBase.replace(/\/$/, "")}/`,
        );
        detailUrl.searchParams.set("format", "full");
        return {
          externalId: message.id,
          title: `Gmail message ${message.id}`,
          revision:
            typeof message.threadId === "string" && message.threadId !== ""
              ? message.threadId
              : message.id,
          detail: {
            kind: "gmail_message",
            url: detailUrl.toString(),
            authRef: config.tokenRef,
          },
        };
      });
      const nextPageToken =
        typeof (json as Record<string, unknown>).nextPageToken === "string" &&
        (json as Record<string, unknown>).nextPageToken !== ""
          ? ((json as Record<string, unknown>).nextPageToken as string)
          : undefined;
      return {
        items,
        nextCursor: nextPageToken === undefined ? null : { pageToken: nextPageToken },
        exhausted: nextPageToken === undefined,
      };
    },
    async fetch(item) {
      if (item.content !== undefined) {
        return {
          bytes: Buffer.from(item.content, "utf8"),
          mime: item.mimeType ?? "text/plain",
          ...(item.revision === undefined ? {} : { revision: item.revision }),
        };
      }
      const detail = item.detail;
      if (detail === undefined || detail.kind !== "gmail_message") {
        throw INVALID_CONFIG("gmail_item_detail_required");
      }
      const json = await getJsonWith(transport, detail.url, {
        method: "GET",
        headers: tokenHeader(detail.authRef),
      });
      if (typeof json !== "object" || json === null) {
        throw INVALID_UPSTREAM("gmail_message_invalid");
      }
      const message = json as Record<string, unknown>;
      const headers = headerMapOf(message.payload);
      const payload = isRecord(message.payload) ? message.payload : undefined;
      const body = payload === undefined ? "" : gmailBodyOf(payload);
      const lines: string[] = [];
      for (const name of ["subject", "from", "to", "date"]) {
        const value = headers.get(name);
        if (value !== undefined && value !== "") {
          lines.push(`${name[0]!.toUpperCase()}${name.slice(1)}: ${value}`);
        }
      }
      if (lines.length > 0) {
        lines.push("");
      }
      lines.push(body);
      const internalDate =
        typeof message.internalDate === "string" && message.internalDate !== ""
          ? message.internalDate
          : item.revision;
      return {
        bytes: Buffer.from(lines.join("\n"), "utf8"),
        mime: "text/plain",
        ...(internalDate === undefined ? {} : { revision: internalDate }),
      };
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function headerMapOf(payload: unknown): Map<string, string> {
  const headers = new Map<string, string>();
  if (!isRecord(payload) || !Array.isArray(payload.headers)) {
    return headers;
  }
  for (const raw of payload.headers) {
    if (!isRecord(raw)) {
      continue;
    }
    const name = typeof raw.name === "string" ? raw.name.toLowerCase() : undefined;
    const value = typeof raw.value === "string" ? raw.value : undefined;
    if (name !== undefined && value !== undefined) {
      headers.set(name, value);
    }
  }
  return headers;
}

function gmailBodyOf(payload: Record<string, unknown>): string {
  const plain: string[] = [];
  const html: string[] = [];
  const visit = (part: Record<string, unknown>): void => {
    const mimeType = typeof part.mimeType === "string" ? part.mimeType.toLowerCase() : "";
    const data = bodyDataOf(part.body);
    if (data !== undefined) {
      if (mimeType === "text/plain") {
        plain.push(data);
      } else if (mimeType === "text/html") {
        html.push(data);
      }
    }
    if (Array.isArray(part.parts)) {
      for (const child of part.parts) {
        if (isRecord(child)) {
          visit(child);
        }
      }
    }
  };
  visit(payload);
  if (plain.length > 0) {
    return plain.join("\n\n").trim();
  }
  if (html.length > 0) {
    return stripHtml(html.join("\n"));
  }
  return "";
}

function bodyDataOf(body: unknown): string | undefined {
  if (!isRecord(body) || typeof body.data !== "string" || body.data === "") {
    return undefined;
  }
  return Buffer.from(body.data, "base64url").toString("utf8");
}

export const gmailSourceConnector = createGmailSourceConnector();
