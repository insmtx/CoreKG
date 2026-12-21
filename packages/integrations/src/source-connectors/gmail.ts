import { AppError } from "@corekg/framework";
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

interface GmailPage {
  items: SourceItem[];
  nextCursor: unknown;
  exhausted: boolean;
}

interface HistoryMessageState {
  threadId: string;
  deleted: boolean;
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
      const pageLimit = boundedLimit(input.limit, 100);
      const pageToken = stringField(cursor, "pageToken");
      const startHistoryId = stringField(cursor, "startHistoryId");
      const cursorHistoryId =
        stringField(cursor, "historyId") ??
        (typeof input.cursor === "string" && input.cursor !== ""
          ? input.cursor
          : undefined);
      if (startHistoryId !== undefined) {
        return listWithHistoryFallback(transport, config, {
          startHistoryId,
          pageToken,
          latestHistoryId: cursorHistoryId,
          pageLimit,
        });
      }
      if (pageToken !== undefined) {
        return listFull(transport, config, pageToken, pageLimit, cursorHistoryId);
      }
      if (cursorHistoryId !== undefined) {
        return listWithHistoryFallback(transport, config, {
          startHistoryId: cursorHistoryId,
          pageLimit,
        });
      }
      return listFull(transport, config, undefined, pageLimit, undefined);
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

async function listFull(
  transport: SourceTransport,
  config: GmailConfig,
  pageToken: string | undefined,
  pageLimit: number,
  baselineHistoryId: string | undefined,
): Promise<GmailPage> {
  const historyId = baselineHistoryId ?? (await fetchProfileHistoryId(transport, config));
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
  if (!isRecord(json)) {
    throw INVALID_UPSTREAM("response_messages_missing");
  }
  const rawMessages = json.messages === undefined ? [] : json.messages;
  if (!Array.isArray(rawMessages)) {
    throw INVALID_UPSTREAM("response_messages_missing");
  }
  const items: SourceItem[] = rawMessages.map((raw, index) => {
    if (!isRecord(raw)) {
      throw INVALID_UPSTREAM(`item_${index}_must_be_object`);
    }
    if (typeof raw.id !== "string" || raw.id === "") {
      throw INVALID_CONFIG(`item_${index}_missing_id`);
    }
    const threadId =
      typeof raw.threadId === "string" && raw.threadId !== ""
        ? raw.threadId
        : raw.id;
    return messageItemOf(config, raw.id, threadId);
  });
  const nextPageToken = stringField(json, "nextPageToken");
  if (nextPageToken !== undefined) {
    return {
      items,
      nextCursor: { pageToken: nextPageToken, historyId },
      exhausted: false,
    };
  }
  return {
    items,
    nextCursor: { historyId },
    exhausted: true,
  };
}

// shortcut: history.list has no q filter, so incremental sync ignores config.query; add per-message filtering if query-scoped incremental sync is required.
async function listWithHistoryFallback(
  transport: SourceTransport,
  config: GmailConfig,
  input: {
    startHistoryId: string;
    pageToken?: string | undefined;
    latestHistoryId?: string | undefined;
    pageLimit: number;
  },
): Promise<GmailPage> {
  try {
    return await listHistory(transport, config, input);
  } catch (error) {
    if (isUpstreamNotFound(error)) {
      return listFull(transport, config, undefined, input.pageLimit, undefined);
    }
    throw error;
  }
}

async function listHistory(
  transport: SourceTransport,
  config: GmailConfig,
  input: {
    startHistoryId: string;
    pageToken?: string | undefined;
    latestHistoryId?: string | undefined;
    pageLimit: number;
  },
): Promise<GmailPage> {
  const url = joinUrl(
    config.baseUrl,
    `gmail/v1/users/${encodeURIComponent(config.userId)}/history`,
  );
  url.searchParams.set("startHistoryId", input.startHistoryId);
  url.searchParams.set("maxResults", String(input.pageLimit));
  if (input.pageToken !== undefined) {
    url.searchParams.set("pageToken", input.pageToken);
  }
  const json = await getJsonWith(transport, url.toString(), {
    method: "GET",
    headers: config.auth,
  });
  if (!isRecord(json)) {
    throw INVALID_UPSTREAM("response_history_missing");
  }
  const rawHistory = json.history === undefined ? [] : json.history;
  if (!Array.isArray(rawHistory)) {
    throw INVALID_UPSTREAM("response_history_missing");
  }
  const items = historyItemsOf(rawHistory, config);
  const latestHistoryId = historyIdOf(json) ?? input.latestHistoryId;
  const nextPageToken = stringField(json, "nextPageToken");
  if (nextPageToken !== undefined) {
    return {
      items,
      nextCursor: {
        startHistoryId: input.startHistoryId,
        pageToken: nextPageToken,
        ...(latestHistoryId === undefined ? {} : { historyId: latestHistoryId }),
      },
      exhausted: false,
    };
  }
  const nextHistoryId =
    latestHistoryId ?? (await fetchProfileHistoryId(transport, config));
  return {
    items,
    nextCursor: { historyId: nextHistoryId },
    exhausted: true,
  };
}

function historyItemsOf(history: unknown[], config: GmailConfig): SourceItem[] {
  const states = new Map<string, HistoryMessageState>();
  const apply = (raw: unknown, mode: "message" | "deleted" | "restored"): void => {
    if (!isRecord(raw)) {
      return;
    }
    const message = isRecord(raw.message) ? raw.message : raw;
    const id = message.id;
    if (typeof id !== "string" || id === "") {
      throw INVALID_UPSTREAM("history_message_missing_id");
    }
    const threadId =
      typeof message.threadId === "string" && message.threadId !== ""
        ? message.threadId
        : id;
    const trashed = labelIdsOf(message).includes("TRASH");
    const deleted =
      mode === "deleted" ? true : mode === "restored" ? false : trashed;
    states.set(id, { threadId, deleted });
  };
  history.forEach((rawEntry, entryIndex) => {
    if (!isRecord(rawEntry)) {
      throw INVALID_UPSTREAM(`history_${entryIndex}_must_be_object`);
    }
    for (const field of ["messages", "messagesAdded"] as const) {
      for (const raw of historyArrayOf(rawEntry[field], entryIndex, field)) {
        apply(raw, "message");
      }
    }
    for (const raw of historyArrayOf(rawEntry.labelsAdded, entryIndex, "labelsAdded")) {
      if (eventLabelIdsOf(raw).includes("TRASH")) {
        apply(raw, "deleted");
      }
    }
    for (const raw of historyArrayOf(rawEntry.labelsRemoved, entryIndex, "labelsRemoved")) {
      if (eventLabelIdsOf(raw).includes("TRASH")) {
        apply(raw, "restored");
      }
    }
    for (const raw of historyArrayOf(rawEntry.messagesDeleted, entryIndex, "messagesDeleted")) {
      apply(raw, "deleted");
    }
  });
  const items: SourceItem[] = [];
  for (const [id, state] of states) {
    items.push(
      state.deleted
        ? { externalId: id, deleted: true }
        : messageItemOf(config, id, state.threadId),
    );
  }
  return items;
}

function historyArrayOf(raw: unknown, entryIndex: number, field: string): unknown[] {
  if (raw === undefined) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw INVALID_UPSTREAM(`history_${entryIndex}_${field}_must_be_array`);
  }
  return raw;
}

function eventLabelIdsOf(raw: unknown): string[] {
  if (!isRecord(raw)) {
    return [];
  }
  const direct = labelIdsOf(raw);
  if (direct.length > 0) {
    return direct;
  }
  return isRecord(raw.message) ? labelIdsOf(raw.message) : [];
}

function labelIdsOf(record: Record<string, unknown>): string[] {
  if (!Array.isArray(record.labelIds)) {
    return [];
  }
  return record.labelIds.filter((value): value is string => typeof value === "string");
}

function messageItemOf(
  config: GmailConfig,
  id: string,
  threadId: string,
): SourceItem {
  const detailBase = joinUrl(
    config.baseUrl,
    `gmail/v1/users/${encodeURIComponent(config.userId)}/messages`,
  ).toString();
  const detailUrl = new URL(
    encodeURIComponent(id),
    `${detailBase.replace(/\/$/, "")}/`,
  );
  detailUrl.searchParams.set("format", "full");
  return {
    externalId: id,
    title: `Gmail message ${id}`,
    revision: threadId,
    detail: {
      kind: "gmail_message",
      url: detailUrl.toString(),
      authRef: config.tokenRef,
    },
  };
}

async function fetchProfileHistoryId(
  transport: SourceTransport,
  config: GmailConfig,
): Promise<string> {
  const url = joinUrl(
    config.baseUrl,
    `gmail/v1/users/${encodeURIComponent(config.userId)}/profile`,
  );
  const json = await getJsonWith(transport, url.toString(), {
    method: "GET",
    headers: config.auth,
  });
  if (!isRecord(json)) {
    throw INVALID_UPSTREAM("response_profile_missing");
  }
  const historyId = historyIdOf(json);
  if (historyId === undefined) {
    throw INVALID_UPSTREAM("response_profile_history_id_missing");
  }
  return historyId;
}

function historyIdOf(record: Record<string, unknown>): string | undefined {
  const value = record.historyId;
  if (typeof value === "string" && value.trim() !== "") {
    return value.trim();
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function isUpstreamNotFound(error: unknown): boolean {
  return (
    error instanceof AppError &&
    error.code === "source_fetch_failed" &&
    error.message === "upstream_status_404"
  );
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
