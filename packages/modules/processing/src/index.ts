export { validateIr } from "./application/ir-validator.js";
export {
  EXCEL_MAX_CELLS,
  EXCEL_MAX_SHEETS,
  ExcelParseError,
  assertExcelLimits,
  buildParsedColumns,
  excelSheetLimitError,
  sheetFromMatrix,
} from "./domain/excel.js";
export type { ParsedColumn, ParsedSheet } from "./domain/excel.js";
export {
  PARSERS,
  createBuiltInParserCatalog,
  createParserResolver,
  parserPluginKey,
  parserPluginManifestOf,
  parserPluginManifests,
  routeParser,
} from "./domain/parser-router.js";
export type {
  ParserExecution,
  ParserName,
  ParserResolution,
  ParserResolver,
  ParserRoute,
} from "./domain/parser-router.js";
export {
  createParseEnqueuer,
  createProcessingModule,
  createProcessingServices,
  PARSE_QUEUE_NAME,
} from "./module.js";
export {
  PARSE_DOCUMENT_JOB_TYPE,
  PARSE_DOCUMENT_QUEUE,
  PARSE_EXCEL_JOB_TYPE,
  PARSE_EXCEL_QUEUE,
  PARSE_JOB_TYPE,
  PARSE_QUEUE,
  ParseService,
} from "./application/parse-service.js";
export { PostgresProcessingRepository } from "./infrastructure/postgres-processing.repository.js";
export type { ParseServiceDeps, ParseTask } from "./application/parse-service.js";
export type { ProcessingModuleDeps, ProcessingServices } from "./module.js";
export type {
  ExcelImportPort,
  ExcelImportedSheet,
  ParseJob,
  ProcessingRepository,
  VersionContext,
} from "./application/ports.js";
export { parseWorkbook, parseXlsx } from "./infrastructure/excel-parser.js";
export { parseCsv } from "./infrastructure/csv-parser.js";
export { parseDocx } from "./infrastructure/docx-parser.js";
export { parsePptx } from "./infrastructure/pptx-parser.js";
export { parseHtml } from "./infrastructure/html-parser.js";
export { EXCEL_ROWS_PER_PASSAGE, buildExcelIr } from "./infrastructure/excel-ir.js";
export { ParserError, buildDocumentIr } from "./domain/document-ir.js";
export type { IrBlockInput, IrLocation } from "./domain/document-ir.js";
export { runParserHandler } from "./plugins/parser-handlers.js";
export type { ParserExtractHandler, ParserExtractInput } from "./plugins/parser-handlers.js";
export {
  PARSER_ROUTER_VERSION,
  createParserRouterHandler,
  parserRouterManifest,
} from "./plugins/parser-router-plugin.js";
export type { ParserRouterHandlerDeps } from "./plugins/parser-router-plugin.js";
export type { ParsePipelineMeta } from "./application/parse-service.js";
export {
  asrTransformManifest,
  mediaTransformManifests,
  multimodalTransformManifest,
} from "./plugins/media-plugins.js";
export {
  LEGACY_OFFICE_TARGETS,
  MODERN_OFFICE_MIME,
  OfficeConversionError,
  isLegacyOfficeParser,
  modernFileName,
} from "./application/office-converter.js";
export type {
  LegacyOfficeConversionInput,
  LegacyOfficeConversionResult,
  LegacyOfficeConverter,
  LegacyOfficeSourceParser,
  LegacyOfficeTarget,
} from "./application/office-converter.js";
export {
  createLibreOfficeConverter,
  resolveLibreOfficeBinary,
} from "./infrastructure/libreoffice-converter.js";
export type { LibreOfficeConverterOptions } from "./infrastructure/libreoffice-converter.js";
