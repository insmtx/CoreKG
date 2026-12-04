import { fileSourceConnector } from "./file.js";
import { manualSourceConnector } from "./manual.js";
import { webSourceConnector } from "./web.js";
import type { SourceConnector, SourceConnectorType } from "./types.js";

export function createSourceConnectors(
  extra: SourceConnector[] = [],
): Map<SourceConnectorType, SourceConnector> {
  const connectors = new Map<SourceConnectorType, SourceConnector>();
  for (const connector of [fileSourceConnector, manualSourceConnector, webSourceConnector, ...extra]) {
    connectors.set(connector.type, connector);
  }
  return connectors;
}

export { fileSourceConnector } from "./file.js";
export { manualSourceConnector } from "./manual.js";
export { fetchPublicUrl, webSourceConnector } from "./web.js";
export type { SourceConnector, SourceConnectorType, SourceItem } from "./types.js";
