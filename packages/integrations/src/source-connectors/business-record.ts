import {
  assertAuthRef,
  assertConnectorUrl,
  authHeader,
  getJson,
  jsonPath,
  textOf,
} from "./http.js";
import {
  INVALID_CONFIG,
  configObject,
  requiredString,
  type SourceConnector,
  type SourceItem,
} from "./types.js";

interface RecordConfig {
  baseUrl: string;
  resourceType: string;
  authRef: string | undefined;
  listPath: string;
  itemPath: string | undefined;
  idField: string;
  titleField: string | undefined;
  contentField: string;
  updatedAtField: string;
}

function recordConfigOf(config: unknown): RecordConfig {
  const value = configObject(config);
  const baseUrl = assertConnectorUrl(requiredString(value, "base_url")).toString();
  const resourceType = requiredString(value, "resource_type");
  const listPath = requiredString(value, "list_path");
  const idField = requiredString(value, "id_field");
  const contentField = requiredString(value, "content_field");
  if (value.item_path !== undefined && typeof value.item_path !== "string") {
    throw INVALID_CONFIG("item_path_must_be_string");
  }
  if (value.title_field !== undefined && typeof value.title_field !== "string") {
    throw INVALID_CONFIG("title_field_must_be_string");
  }
  if (value.updated_at_field !== undefined && typeof value.updated_at_field !== "string") {
    throw INVALID_CONFIG("updated_at_field_must_be_string");
  }
  const authRef =
    value.token_ref === undefined ? undefined : assertAuthRef(value, "token_ref");
  if (authRef !== undefined) {
    authHeader(authRef);
  }
  return {
    baseUrl,
    resourceType,
    authRef,
    listPath,
    itemPath:
      typeof value.item_path === "string" && value.item_path.trim() !== ""
        ? value.item_path.trim()
        : undefined,
    idField,
    titleField:
      typeof value.title_field === "string" && value.title_field.trim() !== ""
        ? value.title_field.trim()
        : undefined,
    contentField,
    updatedAtField:
      typeof value.updated_at_field === "string" && value.updated_at_field.trim() !== ""
        ? value.updated_at_field.trim()
        : "updated_at",
  };
}

function expand(path: string, id: string): string {
  return path.replaceAll("{id}", encodeURIComponent(id));
}

function listValues(json: unknown): unknown[] {
  if (Array.isArray(json)) {
    return json;
  }
  if (typeof json === "object" && json !== null) {
    const items = (json as { items?: unknown }).items;
    if (Array.isArray(items)) {
      return items;
    }
  }
  throw new Error("response_items_missing");
}

function cursorText(cursor: unknown): string | undefined {
  if (typeof cursor !== "object" || cursor === null) {
    return cursor === null || cursor === undefined || cursor === "" ? undefined : String(cursor);
  }
  const value = (cursor as { value?: unknown }).value;
  return value === undefined || value === null || value === "" ? undefined : String(value);
}

export const businessRecordSourceConnector: SourceConnector = {
  type: "business_record",
  validateConfig(config: unknown): void {
    recordConfigOf(config);
  },
  async list(input) {
    const config = recordConfigOf(input.config);
    const url = new URL(
      config.listPath.replaceAll("{resource_type}", encodeURIComponent(config.resourceType)),
      config.baseUrl,
    );
    url.searchParams.set("limit", String(input.limit));
    const after = cursorText(input.cursor);
    if (after !== undefined) {
      url.searchParams.set("updated_after", after);
    }
    const json = await getJson(url.toString(), {
      method: "GET",
      headers: config.authRef === undefined ? {} : authHeader(config.authRef),
    });
    const values = listValues(json);
    const detailBase = config.itemPath;
    const items: SourceItem[] = values.map((raw, index) => {
      if (typeof raw !== "object" || raw === null) {
        throw INVALID_CONFIG(`item_${index}_must_be_object`);
      }
      const record = raw as Record<string, unknown>;
      const id = jsonPath(record, config.idField);
      if (id === undefined || id === null || String(id) === "") {
        throw INVALID_CONFIG(`item_${index}_missing_id`);
      }
      const title = config.titleField === undefined ? undefined : jsonPath(record, config.titleField);
      const updatedAt = jsonPath(record, config.updatedAtField);
      const content = detailBase === undefined ? jsonPath(record, config.contentField) : undefined;
      return {
        externalId: String(id),
        ...(title === undefined ? {} : { title: textOf(title) }),
        ...(updatedAt === undefined || updatedAt === null
          ? {}
          : { revision: String(updatedAt) }),
        ...(content === undefined ? {} : { content: textOf(content) }),
        ...(detailBase === undefined
          ? {}
          : {
              detail: {
                kind: "field" as const,
                url: new URL(expand(detailBase, String(id)), config.baseUrl).toString(),
                contentField: config.contentField,
                ...(config.authRef === undefined ? {} : { authRef: config.authRef }),
              },
            }),
      };
    });
    const last = values.at(-1);
    const nextCursor =
      last === undefined || typeof last !== "object" || last === null
        ? null
        : (jsonPath(last, config.updatedAtField) ?? null);
    return {
      items,
      nextCursor: nextCursor === null ? null : { value: nextCursor },
      exhausted: items.length < input.limit || nextCursor === null,
    };
  },
  async fetch(item) {
    if (item.content !== undefined) {
      return { bytes: Buffer.from(item.content, "utf8"), mime: item.mimeType ?? "text/plain" };
    }
    if (item.detail === undefined || item.detail.kind !== "field") {
      throw INVALID_CONFIG("business_record_item_content_required");
    }
    const json = await getJson(item.detail.url, {
      method: "GET",
      headers: item.detail.authRef === undefined ? {} : authHeader(item.detail.authRef),
    });
    return { bytes: Buffer.from(textOf(jsonPath(json, item.detail.contentField)), "utf8"), mime: "text/plain" };
  },
};
