export type LegacyOfficeSourceParser = "doc" | "ppt" | "xls";
export type LegacyOfficeTarget = "docx" | "pptx" | "xlsx";

export const LEGACY_OFFICE_TARGETS: Record<LegacyOfficeSourceParser, LegacyOfficeTarget> = {
  doc: "docx",
  ppt: "pptx",
  xls: "xlsx",
};

export const MODERN_OFFICE_MIME: Record<LegacyOfficeTarget, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

export interface LegacyOfficeConversionInput {
  bytes: Buffer;
  fileName: string;
  target: LegacyOfficeTarget;
}

export interface LegacyOfficeConversionResult {
  bytes: Buffer;
  fileName: string;
}

/** Converts legacy binary Office documents into their OOXML equivalents. */
export interface LegacyOfficeConverter {
  convert(input: LegacyOfficeConversionInput): Promise<LegacyOfficeConversionResult>;
}

export class OfficeConversionError extends Error {
  constructor(public readonly reason: string) {
    super(reason);
    this.name = "OfficeConversionError";
  }
}

export function isLegacyOfficeParser(parser: string): parser is LegacyOfficeSourceParser {
  return parser === "doc" || parser === "ppt" || parser === "xls";
}

export function modernFileName(fileName: string, target: LegacyOfficeTarget): string {
  const base = fileName.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || `source.${target}`;
  const dot = base.lastIndexOf(".");
  return `${dot > 1 ? base.slice(0, dot) : base}.${target}`;
}
