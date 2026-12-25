export type ChatRole = "system" | "user" | "assistant";

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

/** Structural copy of a parsed Excel sheet; the document module owns storage. */
export interface ExcelSheetRef {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  documentId: number;
  documentVersionId: number;
  sheetIndex: number;
  sheetName: string;
  headerRow: number;
  totalRows: number;
  totalColumns: number;
  columns: Array<{ sourceName: string; name: string; type: string }>;
  dataTable: string;
  status: "active" | "invalid";
}

/** Implemented by the document module; only read/query capabilities are exposed. */
export interface ExcelQueryPort {
  findSheets(orgId: number, publicIds: string[]): Promise<ExcelSheetRef[]>;
  sheetDdl(sheets: ExcelSheetRef[]): string[];
  runSelect(
    sql: string,
    allowedTables: string[],
  ): Promise<{ columns: string[]; rows: string[][] }>;
}

/** Model gateway with the `qa` scene; injected by the backend. */
export interface ExcelChatPort {
  chat(input: { orgId: number; messages: ChatMessage[] }): Promise<string>;
}

export interface ExcelQaDeps {
  tables: ExcelQueryPort;
  chat: ExcelChatPort;
}

/** Structural slice of the retrieval engine; the backend injects the real one. */
export interface ContextRetrievalPort {
  query(input: {
    orgId: number;
    namespaceIds: number[];
    query: string;
    mode?: "fast" | "adaptive" | "agentic";
    topK?: number;
    includeEvidence?: boolean;
    aclSubject: { type: "user" | "api_key"; id: number };
  }): Promise<{
    degraded: string[];
    items: Array<{
      passagePublicId: string;
      documentPublicId: string;
      documentVersionPublicId: string;
      namespaceId: number;
      content: string;
      contentType?: string;
      headingPath?: string[];
      tokenCount?: number | undefined;
      createdAt?: Date | undefined;
      scores: { final: number };
      evidence: Array<{
        publicId: string;
        type: string;
        page: number | null;
        blockId: string;
      }>;
    }>;
  }>;
}
