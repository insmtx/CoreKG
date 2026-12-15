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
export { PARSERS, routeParser } from "./domain/parser-router.js";
export type { ParserName, ParserRoute } from "./domain/parser-router.js";
export {
  createParseEnqueuer,
  createProcessingModule,
  createProcessingServices,
  PARSE_QUEUE_NAME,
} from "./module.js";
export {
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
export {
  PARSER_ROUTER_VERSION,
  createParserRouterHandler,
  parserRouterManifest,
} from "./plugins/parser-router-plugin.js";
export type { ParserRouterHandlerDeps } from "./plugins/parser-router-plugin.js";
export type { ParsePipelineMeta } from "./application/parse-service.js";
