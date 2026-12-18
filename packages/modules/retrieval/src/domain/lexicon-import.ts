import { AppError } from "@corekg/framework";

const EXTRACT_MAX_ITEMS = 200;

export interface ParsedSynonymDraft {
  word: string;
  childWords: string[];
}

function invalid(): never {
  throw new AppError("invalid_argument", 400, "lexicon_import_extract_invalid");
}

function stripCodeFence(content: string): string {
  const trimmed = content.trim();
  const match = /^```[a-zA-Z0-9_-]*\s*([\s\S]*?)\s*```$/.exec(trimmed);
  return match?.[1] ?? trimmed;
}

export function parseSynonymExtraction(content: string): ParsedSynonymDraft[] {
  let decoded: unknown;
  try {
    decoded = JSON.parse(stripCodeFence(content));
  } catch {
    invalid();
  }
  if (!Array.isArray(decoded) || decoded.length > EXTRACT_MAX_ITEMS) {
    invalid();
  }
  return decoded.map((item) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      invalid();
    }
    const record = item as Record<string, unknown>;
    const word = record.word;
    if (typeof word !== "string") {
      invalid();
    }
    const rawChildren = record.child_words;
    let childWords: string[];
    if (rawChildren === undefined) {
      childWords = [];
    } else {
      if (
        !Array.isArray(rawChildren) ||
        rawChildren.some((child) => typeof child !== "string")
      ) {
        invalid();
      }
      childWords = rawChildren as string[];
    }
    return { word, childWords };
  });
}
