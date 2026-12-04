import { CoreKgClient } from "@corekg/sdk";

export interface McpBaseURLs {
  corekg: string;
  insgraph: string;
}

/** One client per MCP request, bound to that caller's bearer token. */
export function createMcpClient(input: {
  apiKey: string;
  baseURLs: McpBaseURLs;
  fetch?: typeof fetch;
}): CoreKgClient {
  return new CoreKgClient({
    corekgBaseURL: input.baseURLs.corekg,
    insgraphBaseURL: input.baseURLs.insgraph,
    apiKey: input.apiKey,
    ...(input.fetch === undefined ? {} : { fetch: input.fetch }),
  });
}
