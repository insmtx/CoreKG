import {
  assertAuthRef,
  assertConnectorUrl,
  authHeader,
  getJson,
  itemsOf,
  jsonPath,
  textOf,
} from "./http.js";
import {
  INVALID_CONFIG,
  configObject,
  optionalInteger,
  requiredString,
  type SourceConnector,
  type SourceItem,
} from "./types.js";

interface ApiConfig {
  baseUrl: string;
  method: "GET" | "POST";
  authRef: string | undefined;
  listPath: string;
  itemsPath: string;
  idField: string;
  titleField: string | undefined;
  contentField: string;
  cursorField: string | undefined;
  cursorParam: string;
}

function apiConfigOf(config: unknown): ApiConfig {
  const value = configObject(config);
  const baseUrl = assertConnectorUrl(requiredString(value, "base_url")).toString();
  const method = (value.method === "POST" ? "POST" : requiredMethod(value.method));
  const listPath = requiredString(value, "list_path");
  const idField = requiredString(value, "id_field");
  const contentField = requiredString(value, "content_field");
  const cursorField =
    typeof value.cursor_field === "string" && value.cursor_field.trim() !== ""
      ? value.cursor_field.trim()
      : undefined;
  const cursorParam =
    typeof value.cursor_param === "string" && value.cursor_param.trim() !== ""
      ? value.cursor_param.trim()
      : "cursor";
  if (cursorField === undefined && value.cursor_field !== undefined) {
    throw INVALID_CONFIG("cursor_field_must_be_string");
  }
  if (value.items_path !== undefined && typeof value.items_path !== "string") {
    throw INVALID_CONFIG("items_path_must_be_string");
  }
  if (value.title_field !== undefined && typeof value.title_field !== "string") {
    throw INVALID_CONFIG("title_field_must_be_string");
  }
  const authRef =
    value.header_ref === undefined ? undefined : assertAuthRef(value, "header_ref");
  if (authRef !== undefined) {
    authHeader(authRef);
  }
  optionalInteger(value, "timeout_ms");
  return {
    baseUrl,
    method,
    authRef,
    listPath,
    itemsPath: typeof value.items_path === "string" ? value.items_path : "",
    idField,
    titleField:
      typeof value.title_field === "string" && value.title_field.trim() !== ""
        ? value.title_field.trim()
        : undefined,
    contentField,
    cursorField,
    cursorParam,
  };
}

function requiredMethod(value: unknown): "GET" {
  if (value === undefined || value === "GET") {
    return "GET";
  }
  throw INVALID_CONFIG("method_must_be_get_or_post");
}

function cursorValue(cursor: unknown): unknown {
  if (typeof cursor !== "object" || cursor === null) {
    return cursor === null ? undefined : cursor;
  }
  const value = (cursor as { value?: unknown }).value;
  return value === undefined || value === null || value === "" ? undefined : value;
}

export const apiSourceConnector: SourceConnector = {
  type: "api",
  validateConfig(config: unknown): void {
    apiConfigOf(config);
  },
  async list(input) {
    const config = apiConfigOf(input.config);
    const before = cursorValue(input.cursor);
    const url = new URL(config.listPath, config.baseUrl);
    const body =
      config.method === "POST"
        ? JSON.stringify({
            ...(before === undefined ? {} : { [config.cursorParam]: before }),
            limit: input.limit,
          })
        : undefined;
    if (body === undefined && before !== undefined) {
      url.searchParams.set(config.cursorParam, String(before));
    }
    const json = await getJson(url.toString(), {
      method: config.method,
      headers: config.authRef === undefined ? {} : authHeader(config.authRef),
      ...(body === undefined ? {} : { body }),
    });
    const rawItems = itemsOf(json, config.itemsPath);
    const items: SourceItem[] = rawItems.map((raw, index) => {
      if (typeof raw !== "object" || raw === null) {
        throw INVALID_CONFIG(`item_${index}_must_be_object`);
      }
      const record = raw as Record<string, unknown>;
      const id = jsonPath(record, config.idField);
      if (id === undefined || id === null || String(id) === "") {
        throw INVALID_CONFIG(`item_${index}_missing_id`);
      }
      const content = jsonPath(record, config.contentField);
      const title = config.titleField === undefined ? undefined : jsonPath(record, config.titleField);
      const cursor = config.cursorField === undefined ? undefined : jsonPath(record, config.cursorField);
      return {
        externalId: String(id),
        ...(title === undefined ? {} : { title: textOf(title) }),
        ...(cursor === undefined ? {} : { revision: String(cursor) }),
        content: textOf(content),
      };
    });
    const last = rawItems.at(-1);
    const nextCursor =
      config.cursorField === undefined || last === undefined
        ? null
        : (jsonPath(last, config.cursorField) ?? null);
    return {
      items,
      nextCursor: nextCursor === null ? null : { value: nextCursor },
      exhausted: items.length < input.limit || nextCursor === null,
    };
  },
  async fetch(item) {
    if (item.content === undefined) {
      throw INVALID_CONFIG("api_item_content_required");
    }
    return { bytes: Buffer.from(item.content, "utf8"), mime: item.mimeType ?? "text/plain" };
  },
};
