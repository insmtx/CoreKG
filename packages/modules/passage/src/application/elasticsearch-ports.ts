import type { PassageSearchFilter, PassageHit } from "./search-port.js";

export interface EsSearchHit {
  _id?: string;
  _score?: number;
  _source?: Record<string, unknown>;
}

export interface EsSearchResponse {
  hits?: {
    total?: { value?: number } | number;
    hits?: EsSearchHit[];
  };
}

/** Structural subset of the Elasticsearch HTTP client used by passage indexing/search. */
export interface ElasticsearchChunkClient {
  search(index: string, body: unknown): Promise<unknown>;
  bulk(
    index: string,
    operations: unknown[],
    options?: { refresh?: boolean },
  ): Promise<void>;
  deleteByQuery(
    index: string,
    query: unknown,
    options?: { refresh?: boolean },
  ): Promise<void>;
}

export interface ElasticsearchKeywordPort {
  keyword(filter: PassageSearchFilter): Promise<PassageHit[]>;
}

export interface ElasticsearchIndexOptions {
  db: import("@corekg/framework").Db;
  client: ElasticsearchChunkClient;
  index: string;
  refresh?: boolean;
}
