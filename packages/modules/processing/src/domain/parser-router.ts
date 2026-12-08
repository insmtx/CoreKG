export const PARSERS = ["mineru", "plaintext", "excel"] as const;
export type ParserName = (typeof PARSERS)[number];

export type ParserRoute = ParserName | { unsupported: string };

const MINERU_MIMES = new Set(["application/pdf"]);
const PLAINTEXT_MIMES = new Set(["text/plain", "text/markdown"]);
const EXCEL_MIMES = new Set([
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "text/csv",
]);

/**
 * Mime wins; the extension is only a fallback when the client sent a generic
 * type. Unknown input is reported explicitly instead of becoming an empty doc.
 */
export function routeParser(input: { mimeType: string; fileName: string }): ParserRoute {
  const mime = input.mimeType.split(";")[0]!.trim().toLowerCase();
  if (MINERU_MIMES.has(mime)) {
    return "mineru";
  }
  if (PLAINTEXT_MIMES.has(mime)) {
    return "plaintext";
  }
  if (EXCEL_MIMES.has(mime)) {
    return "excel";
  }
  const extension = extensionOf(input.fileName);
  if (extension === "pdf") {
    return "mineru";
  }
  if (extension === "txt" || extension === "md") {
    return "plaintext";
  }
  if (extension === "xlsx" || extension === "csv") {
    return "excel";
  }
  return { unsupported: input.mimeType === "" ? extension || "unknown" : input.mimeType };
}

function extensionOf(fileName: string): string {
  const index = fileName.lastIndexOf(".");
  return index <= 0 ? "" : fileName.slice(index + 1).toLowerCase();
}

/** Content kind for profile lookup; `undefined` means no profile can serve it. */
export function contentKindOf(input: { mimeType: string; fileName: string }): "text" | "excel" | undefined {
  const route = routeParser(input);
  return typeof route === "object" ? undefined : route === "excel" ? "excel" : "text";
}
