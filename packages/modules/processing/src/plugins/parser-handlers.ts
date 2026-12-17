import { ParserError, type DocumentIr } from "../domain/document-ir.js";
import type { ParserName } from "../domain/parser-router.js";
import { parseDocx } from "../infrastructure/docx-parser.js";
import { parseHtml } from "../infrastructure/html-parser.js";
import { parsePptx } from "../infrastructure/pptx-parser.js";

export interface ParserExtractInput {
  bytes: Buffer;
  documentVersionId: number;
  fileName: string;
}

export type ParserExtractHandler = (input: ParserExtractInput) => DocumentIr | Promise<DocumentIr>;

const handlers: Record<string, ParserExtractHandler> = {
  docx: parseDocx,
  pptx: parsePptx,
  html: parseHtml,
};

/** Runs the TypeScript parser handler bound to a parser plugin name. */
export async function runParserHandler(
  parser: ParserName,
  input: ParserExtractInput,
): Promise<DocumentIr> {
  const handler = handlers[parser];
  if (handler === undefined) {
    throw new ParserError(`parser_handler_unavailable:${parser}`);
  }
  return handler(input);
}
