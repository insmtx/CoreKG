import {
  assertAuthRef,
  assertConnectorUrl,
  defaultTransport,
  getJsonWith,
  INVALID_UPSTREAM,
  joinUrl,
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

interface SlackConfig {
  baseUrl: string;
  tokenRef: string;
  channelIds: string[];
  auth: Record<string, string>;
}

function slackConfigOf(config: unknown): SlackConfig {
  const value = configObject(config);
  const baseUrl = assertConnectorUrl(
    optionalString(value, "base_url") ?? "https://slack.com/api",
  ).toString();
  const tokenRef = assertAuthRef(value, "token_ref");
  const channelIds = channelIdsOf(value.channel_ids);
  return { baseUrl, tokenRef, channelIds, auth: tokenHeader(tokenRef) };
}

function channelIdsOf(value: unknown): string[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw INVALID_CONFIG("channel_ids_must_be_array");
  }
  const ids = value.map((item, index) => {
    if (typeof item !== "string" || item.trim() === "") {
      throw INVALID_CONFIG(`channel_ids_${index}_must_be_string`);
    }
    return item.trim();
  });
  return [...new Set(ids)];
}

export function createSlackSourceConnector(
  transport: SourceTransport = defaultTransport(),
): SourceConnector {
  return {
    type: "slack",
    validateConfig(config: unknown): void {
      slackConfigOf(config);
    },
    async list(input) {
      const config = slackConfigOf(input.config);
      const cursor = cursorObject(input.cursor);
      const pageLimit = boundedLimit(input.limit, 100);
      const maxTs = maxTsOf(cursor.maxTs);
      const explicitChannels = config.channelIds.length > 0;
      let channels = explicitChannels ? config.channelIds : channelsOf(cursor.channels);
      if (channels === undefined) {
        channels = await discoverChannels(transport, config);
      }
      if (channels.length === 0) {
        return {
          items: [],
          nextCursor: Object.keys(maxTs).length === 0 ? null : { maxTs },
          exhausted: true,
        };
      }
      const channelIndex =
        typeof cursor.channelIndex === "number" &&
        Number.isInteger(cursor.channelIndex) &&
        cursor.channelIndex >= 0
          ? cursor.channelIndex
          : 0;
      if (channelIndex >= channels.length) {
        return {
          items: [],
          nextCursor: Object.keys(maxTs).length === 0 ? null : { maxTs },
          exhausted: true,
        };
      }
      const channel = channels[channelIndex]!;
      const pageCursor =
        typeof cursor.pageCursor === "string" && cursor.pageCursor !== ""
          ? cursor.pageCursor
          : undefined;
      const params: Record<string, string> = {
        channel,
        limit: String(pageLimit),
      };
      if (pageCursor !== undefined) {
        params.cursor = pageCursor;
      }
      if (maxTs[channel] !== undefined) {
        params.oldest = maxTs[channel]!;
      }
      const response = await slackCall(
        transport,
        config,
        "conversations.history",
        params,
      );
      const rawMessages = response.messages === undefined ? [] : response.messages;
      if (!Array.isArray(rawMessages)) {
        throw INVALID_UPSTREAM("response_messages_missing");
      }
      let currentMax =
        typeof cursor.currentMax === "string" && cursor.currentMax !== ""
          ? cursor.currentMax
          : undefined;
      const items: SourceItem[] = rawMessages.map((raw, index) => {
        if (typeof raw !== "object" || raw === null) {
          throw INVALID_UPSTREAM(`item_${index}_must_be_object`);
        }
        const message = raw as Record<string, unknown>;
        const rawTs = message.ts;
        const ts = typeof rawTs === "string" ? rawTs : undefined;
        if (ts === undefined || ts === "") {
          throw INVALID_UPSTREAM(`item_${index}_missing_ts`);
        }
        if (currentMax === undefined || compareTs(ts, currentMax) > 0) {
          currentMax = ts;
        }
        const text = typeof message.text === "string" ? message.text : "";
        const firstLine = text.split("\n")[0]?.trim() ?? "";
        const title = firstLine === "" ? `Slack message ${ts}` : firstLine.slice(0, 120);
        const author =
          typeof message.user === "string"
            ? message.user
            : typeof message.bot_id === "string"
              ? message.bot_id
              : "unknown";
        const numericTs = Number(ts);
        const time = Number.isFinite(numericTs)
          ? new Date(numericTs * 1000).toISOString()
          : ts;
        return {
          externalId: `${channel}:${ts}`,
          title,
          revision: ts,
          mimeType: "text/plain",
          content: `Channel: ${channel}\nAuthor: ${author}\nTime: ${time}\n\n${text}`,
        };
      });
      const metadata = response.response_metadata;
      const nextPage =
        typeof metadata === "object" &&
        metadata !== null &&
        typeof (metadata as Record<string, unknown>).next_cursor === "string" &&
        ((metadata as Record<string, unknown>).next_cursor as string) !== ""
          ? ((metadata as Record<string, unknown>).next_cursor as string)
          : undefined;
      if (nextPage !== undefined) {
        return {
          items,
          nextCursor: {
            ...(explicitChannels ? {} : { channels }),
            channelIndex,
            pageCursor: nextPage,
            maxTs,
            ...(currentMax === undefined ? {} : { currentMax }),
          },
          exhausted: false,
        };
      }
      const doneMaxTs = { ...maxTs };
      if (
        currentMax !== undefined &&
        (doneMaxTs[channel] === undefined || compareTs(currentMax, doneMaxTs[channel]!) > 0)
      ) {
        doneMaxTs[channel] = currentMax;
      }
      const nextIndex = channelIndex + 1;
      if (nextIndex < channels.length) {
        return {
          items,
          nextCursor: {
            ...(explicitChannels ? {} : { channels }),
            channelIndex: nextIndex,
            maxTs: doneMaxTs,
          },
          exhausted: false,
        };
      }
      return {
        items,
        nextCursor: Object.keys(doneMaxTs).length === 0 ? null : { maxTs: doneMaxTs },
        exhausted: true,
      };
    },
    async fetch(item) {
      if (item.content === undefined) {
        throw INVALID_CONFIG("slack_item_content_required");
      }
      return {
        bytes: Buffer.from(item.content, "utf8"),
        mime: item.mimeType ?? "text/plain",
        ...(item.revision === undefined ? {} : { revision: item.revision }),
      };
    },
  };
}

async function slackCall(
  transport: SourceTransport,
  config: SlackConfig,
  method: string,
  params: Record<string, string>,
): Promise<Record<string, unknown>> {
  const url = joinUrl(config.baseUrl, method);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  const json = await getJsonWith(transport, url.toString(), {
    method: "GET",
    headers: config.auth,
  });
  if (typeof json !== "object" || json === null) {
    throw INVALID_UPSTREAM("slack_invalid_response");
  }
  const payload = json as Record<string, unknown>;
  if (payload.ok !== true) {
    const error =
      typeof payload.error === "string" && /^[a-z0-9_]+$/i.test(payload.error)
        ? payload.error
        : "unknown_error";
    throw INVALID_UPSTREAM(`slack_${error}`);
  }
  return payload;
}

async function discoverChannels(
  transport: SourceTransport,
  config: SlackConfig,
): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page += 1) {
    const response = await slackCall(transport, config, "conversations.list", {
      types: "public_channel,private_channel",
      limit: "200",
      ...(cursor === undefined ? {} : { cursor }),
    });
    const channels = response.channels;
    if (channels !== undefined && !Array.isArray(channels)) {
      throw INVALID_UPSTREAM("response_channels_missing");
    }
    if (Array.isArray(channels)) {
      for (const raw of channels) {
        if (typeof raw !== "object" || raw === null) {
          continue;
        }
        const channel = raw as Record<string, unknown>;
        if (
          typeof channel.id === "string" &&
          channel.id !== "" &&
          channel.is_archived !== true &&
          !ids.includes(channel.id)
        ) {
          ids.push(channel.id);
        }
      }
    }
    const metadata = response.response_metadata;
    const next =
      typeof metadata === "object" &&
      metadata !== null &&
      typeof (metadata as Record<string, unknown>).next_cursor === "string"
        ? ((metadata as Record<string, unknown>).next_cursor as string)
        : "";
    if (next === "") {
      break;
    }
    cursor = next;
  }
  return ids;
}

function channelsOf(value: unknown): string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    return undefined;
  }
  return value;
}

function maxTsOf(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [channel, ts] of Object.entries(value)) {
    if (typeof ts === "string" && ts !== "") {
      result[channel] = ts;
    }
  }
  return result;
}

function compareTs(left: string, right: string): number {
  const a = Number(left);
  const b = Number(right);
  if (Number.isFinite(a) && Number.isFinite(b)) {
    return a - b;
  }
  return left.localeCompare(right);
}

export const slackSourceConnector = createSlackSourceConnector();
