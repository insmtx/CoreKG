import { AppError, IMPORT_MAX_ITEMS, parseImportArray } from "@corekg/framework";

export interface ParsedSynonymDraft {
  word: string;
  childWords: string[];
}

export interface ParsedTermDraft {
  word: string;
  description: string;
}

function invalid(): never {
  throw new AppError("invalid_argument", 400, "lexicon_import_extract_invalid");
}

function parseRecords(content: string): Array<Record<string, unknown>> {
  return parseImportArray(content, {
    maxItems: IMPORT_MAX_ITEMS,
    errorCode: "lexicon_import_extract_invalid",
  }).map((item) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      invalid();
    }
    return item as Record<string, unknown>;
  });
}

export function parseSynonymExtraction(content: string): ParsedSynonymDraft[] {
  return parseRecords(content).map((record) => {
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

export function parseTermExtraction(content: string): ParsedTermDraft[] {
  return parseRecords(content).map((record) => {
    const word = record.word;
    const description = record.description;
    if (typeof word !== "string" || typeof description !== "string") {
      invalid();
    }
    return { word, description };
  });
}
