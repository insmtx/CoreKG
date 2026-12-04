export const PARSERS = ["mineru", "plaintext"] as const;
export type ParserName = (typeof PARSERS)[number];

export type ParserRoute = ParserName | { unsupported: string };

const MINERU_MIMES = new Set(["application/pdf"]);
const PLAINTEXT_MIMES = new Set(["text/plain", "text/markdown"]);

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
  const extension = extensionOf(input.fileName);
  if (extension === "pdf") {
    return "mineru";
  }
  if (extension === "txt" || extension === "md") {
    return "plaintext";
  }
  return { unsupported: input.mimeType === "" ? extension || "unknown" : input.mimeType };
}

function extensionOf(fileName: string): string {
  const index = fileName.lastIndexOf(".");
  return index <= 0 ? "" : fileName.slice(index + 1).toLowerCase();
}
