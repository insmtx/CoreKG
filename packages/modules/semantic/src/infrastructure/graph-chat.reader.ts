import type { Db } from "@corekg/framework";
import type { GraphReadContextAuthority } from "@corekg/permission";
import { GraphChatReader } from "../application/graph-chat-reader.js";
import { PostgresGraphQueryRepository } from "./postgres-graph-query.repository.js";
import { PostgresGraphRepository } from "./postgres-graph.repository.js";

/** Wires the semantic graph reader over the injected database and read authority. */
export function createGraphChatReader(db: Db, authority: GraphReadContextAuthority): GraphChatReader {
  return new GraphChatReader(
    new PostgresGraphRepository(db),
    new PostgresGraphQueryRepository(db),
    authority,
  );
}
