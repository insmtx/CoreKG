import { AppError } from "@corekg/framework";
import type { QuerySourceKind, QuerySourcePort } from "../domain/query.js";

/**
 * In-process adapter table (kind -> QuerySourcePort), wired once by the
 * module; resolved sources outside this registry never reach execution.
 */
export class QuerySourceRegistry {
  private readonly ports = new Map<QuerySourceKind, QuerySourcePort>();

  /** Duplicate kind is a wiring bug; throwing keeps the mapping unambiguous. */
  register(port: QuerySourcePort): void {
    if (this.ports.has(port.kind)) {
      throw new AppError("invalid_argument", 400, `query source adapter already registered: ${port.kind}`);
    }
    this.ports.set(port.kind, port);
  }

  resolve(kind: QuerySourceKind): QuerySourcePort {
    const port = this.ports.get(kind);
    if (port === undefined) {
      throw new AppError("query_source_unavailable", 503, "query_source_unavailable");
    }
    return port;
  }
}
