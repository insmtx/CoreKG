import type { Db } from "@corekg/framework";
import { GraphChatReader } from "../application/graph-chat-reader.js";
import { PostgresGraphQueryRepository } from "./postgres-graph-query.repository.js";
import { PostgresGraphRepository } from "./postgres-graph.repository.js";

/** Wires the semantic graph reader over the injected database. */
export function createGraphChatReader(db: Db): GraphChatReader {
  return new GraphChatReader(
    new PostgresGraphRepository(db),
    new PostgresGraphQueryRepository(db),
  );
}
