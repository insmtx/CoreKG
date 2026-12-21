import { AppError } from "../errors/app-error.js";

export function stripCodeFence(content: string): string {
  const trimmed = content.trim();
  const match = /```[a-zA-Z0-9_-]*\s*([\s\S]*?)\s*```/.exec(trimmed);
  return match?.[1] ?? trimmed;
}

export function parseImportArray(
  content: string,
  options: { maxItems: number; errorCode: string },
): unknown[] {
  const invalid = (): never => {
    throw new AppError("invalid_argument", 400, options.errorCode);
  };
  let decoded: unknown;
  try {
    decoded = JSON.parse(stripCodeFence(content));
  } catch {
    invalid();
  }
  if (!Array.isArray(decoded) || decoded.length > options.maxItems) {
    return invalid();
  }
  return decoded;
}
