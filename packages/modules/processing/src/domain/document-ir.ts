export type IrBlockType =
  | "heading"
  | "paragraph"
  | "list"
  | "table"
  | "figure"
  | "chart"
  | "formula"
  | "code"
  | "caption"
  | "header"
  | "footer"
  | "unknown";

export interface IrLocation {
  page: number;
  bbox: [number, number, number, number];
}

export interface IrBlock {
  id: string;
  order: number;
  type: IrBlockType;
  text: string;
  level?: number;
  location: IrLocation;
  table?: { header_rows: number; cells: string[][] };
  figure?: { storage_uri: string; caption: string };
  caption_of?: string;
}

export interface DocumentIr {
  ir_version: "1.0";
  document_version_id: number;
  metadata: {
    title: string;
    language: string;
    page_count: number;
    parser: string;
    parser_version: string;
    partial: boolean;
  };
  blocks: IrBlock[];
}

export class ParserError extends Error {
  constructor(public readonly reason: string) {
    super(reason);
    this.name = "ParserError";
  }
}

export type IrBlockInput = Omit<IrBlock, "id" | "order" | "location"> & {
  location?: IrLocation;
};

const DEFAULT_LOCATION: IrBlock["location"] = { page: 1, bbox: [0, 0, 0, 0] };

/** Builds a contract-valid IR; parsers must never emit an empty or synthetic document. */
export function buildDocumentIr(input: {
  documentVersionId: number;
  title: string;
  parser: string;
  parserVersion: string;
  blocks: readonly IrBlockInput[];
  pageCount?: number;
  partial?: boolean;
}): DocumentIr {
  if (input.blocks.length === 0) {
    throw new ParserError("empty_document");
  }
  return {
    ir_version: "1.0",
    document_version_id: input.documentVersionId,
    metadata: {
      title: input.title,
      language: "",
      page_count: input.pageCount ?? 0,
      parser: input.parser,
      parser_version: input.parserVersion,
      partial: input.partial ?? false,
    },
    blocks: input.blocks.map((block, index) => ({
      ...block,
      id: `b${index + 1}`,
      order: index + 1,
      location: block.location ?? DEFAULT_LOCATION,
    })),
  };
}
