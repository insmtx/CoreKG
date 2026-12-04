import { AppError } from "@corekg/framework";
import type { SourceConnector } from "./types.js";

/** A file source is only a bucket for uploads; the document API does the work. */
export const fileSourceConnector: SourceConnector = {
  type: "file",
  validateConfig(config: unknown): void {
    if (config !== null && typeof config === "object" && Object.keys(config).length > 0) {
      throw new AppError("invalid_argument", 400, "file_source_config_must_be_empty");
    }
  },
  async list() {
    return { items: [], nextCursor: null, exhausted: true };
  },
  async fetch() {
    throw new AppError("source_conflict", 409, "file_source_has_no_items");
  },
};
