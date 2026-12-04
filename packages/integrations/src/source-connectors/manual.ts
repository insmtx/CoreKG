import { configObject, optionalInteger, requiredString, type SourceConnector } from "./types.js";

/** Manual content is a single revision; editing the body produces a new version. */
export const manualSourceConnector: SourceConnector = {
  type: "manual",
  validateConfig(config: unknown): void {
    const value = configObject(config);
    requiredString(value, "content");
    if (value.title !== undefined && typeof value.title !== "string") {
      throw new Error("title_must_be_string");
    }
    optionalInteger(value, "max_length");
  },
  async list(input) {
    const value = configObject(input.config);
    const content = requiredString(value, "content");
    const title = typeof value.title === "string" ? value.title : "Manual entry";
    return {
      items: [{ externalId: "manual", title, mimeType: "text/plain", content }],
      nextCursor: null,
      exhausted: true,
    };
  },
  async fetch(item) {
    return {
      bytes: Buffer.from(item.content ?? "", "utf8"),
      mime: item.mimeType ?? "text/plain",
    };
  },
};
