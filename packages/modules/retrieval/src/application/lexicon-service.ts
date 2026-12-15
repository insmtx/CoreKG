import { AppError } from "@corekg/framework";
import type { SynonymGroup } from "../domain/lexicon.js";
import type {
  LexiconRepository,
  ListLexiconInput,
  NewLexiconGroup,
  UpdateLexiconGroup,
} from "./ports.js";

const WORD_MAX = 64;
const DESCRIPTION_MAX = 255;
const CHILDREN_MAX = 10;

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);
const conflict = (message: string): AppError => new AppError("conflict", 409, message);

function normalizeWord(raw: unknown): string {
  const word = String(raw ?? "").trim();
  if (word === "" || [...word].length > WORD_MAX) {
    throw invalid("lexicon_word_invalid");
  }
  return word;
}

function normalizeChildren(raw: unknown, parent: string): string[] {
  const listed = Array.isArray(raw) ? raw : [];
  const words: string[] = [];
  for (const item of listed) {
    const word = normalizeWord(item);
    if (word === parent) {
      throw invalid("lexicon_child_equals_parent");
    }
    if (!words.includes(word)) {
      words.push(word);
    }
  }
  if (words.length > CHILDREN_MAX) {
    throw invalid("lexicon_children_too_many");
  }
  return words;
}

/** Unique (namespace, kind, word) violations mean the vocabulary already uses that word. */
function translate(error: unknown): never {
  if (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: string }).code === "23505"
  ) {
    throw conflict("lexicon_word_exists");
  }
  throw error;
}

export class LexiconService {
  constructor(private readonly repository: LexiconRepository) {}

  list(input: ListLexiconInput): Promise<SynonymGroup[]> {
    return this.repository.list(input);
  }

  count(
    orgId: number,
    namespaceId: number,
    kind: ListLexiconInput["kind"],
    word?: string,
  ): Promise<number> {
    return this.repository.count(orgId, namespaceId, kind, word);
  }

  async get(
    orgId: number,
    namespaceId: number,
    kind: ListLexiconInput["kind"],
    publicId: string,
  ): Promise<SynonymGroup> {
    const group = await this.repository.findGroup(orgId, namespaceId, kind, publicId);
    if (group === undefined) {
      throw new AppError("not_found", 404, "lexicon_entry_not_found");
    }
    return group;
  }

  async create(input: {
    orgId: number;
    namespaceId: number;
    kind: ListLexiconInput["kind"];
    createdBy: number;
    word: unknown;
    childWords?: unknown;
    description?: unknown;
  }): Promise<SynonymGroup> {
    const word = normalizeWord(input.word);
    try {
      return await this.createEntry({
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        kind: input.kind,
        word,
        createdBy: input.createdBy,
        description:
          input.kind === "major" ? this.descriptionOf(input.description) : "",
        children: input.kind === "synonym" ? normalizeChildren(input.childWords, word) : [],
      });
    } catch (error) {
      return translate(error);
    }
  }

  async update(input: {
    orgId: number;
    namespaceId: number;
    kind: ListLexiconInput["kind"];
    publicId: string;
    word: unknown;
    childWords?: unknown;
    description?: unknown;
  }): Promise<SynonymGroup> {
    const group = await this.get(
      input.orgId,
      input.namespaceId,
      input.kind,
      input.publicId,
    );
    const word = normalizeWord(input.word);
    const patch: UpdateLexiconGroup = {
      word,
      description: input.kind === "major" ? this.descriptionOf(input.description) : "",
      children: input.kind === "synonym" ? normalizeChildren(input.childWords, word) : [],
    };
    try {
      const changed = await this.repository.update(
        input.orgId,
        input.namespaceId,
        input.kind,
        group.id,
        patch,
      );
      if (!changed) {
        throw new AppError("not_found", 404, "lexicon_entry_not_found");
      }
    } catch (error) {
      return translate(error);
    }
    return this.get(input.orgId, input.namespaceId, input.kind, input.publicId);
  }

  async remove(
    orgId: number,
    namespaceId: number,
    kind: ListLexiconInput["kind"],
    publicId: string,
  ): Promise<void> {
    const group = await this.get(orgId, namespaceId, kind, publicId);
    if (!(await this.repository.remove(orgId, namespaceId, kind, group.id))) {
      throw new AppError("not_found", 404, "lexicon_entry_not_found");
    }
  }

  /**
   * V2 let a model choose which words to replace; here every known word in the
   * question is rewritten, which is deterministic and needs no model call.
   * shortcut: loads the namespace lexicon per query, add a cache when QPS matters.
   */
  async expand(input: { orgId: number; namespaceId: number; query: string }): Promise<string> {
    const entries = await this.repository.allActive(input.orgId, input.namespaceId);
    const roots = new Map(entries.filter((entry) => entry.parentId === null).map((entry) => [entry.id, entry]));
    const synonyms: Array<[string, string]> = [];
    for (const entry of entries) {
      if (entry.kind !== "synonym" || entry.parentId === null) continue;
      const root = roots.get(entry.parentId);
      if (root !== undefined && root.word !== entry.word) {
        synonyms.push([entry.word, root.word]);
      }
    }
    const withSynonyms = replaceWords(input.query, synonyms);
    const majors: Array<[string, string]> = entries
      .filter(
        (entry) =>
          entry.kind === "major" &&
          entry.parentId === null &&
          entry.description !== "" &&
          !withSynonyms.includes(`${entry.word}(${entry.description})`),
      )
      .map((entry) => [entry.word, `${entry.word}(${entry.description})`]);
    return replaceWords(withSynonyms, majors);
  }

  private descriptionOf(raw: unknown): string {
    const description = String(raw ?? "").trim();
    if (description === "" || [...description].length > DESCRIPTION_MAX) {
      throw invalid("lexicon_description_invalid");
    }
    return description;
  }

  private createEntry(input: NewLexiconGroup): Promise<SynonymGroup> {
    return this.repository.create(input);
  }
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** One pass, longest word first, so "后倒车雷达" wins over "雷达". */
function replaceWords(text: string, pairs: Array<[string, string]>): string {
  const valid = pairs.filter(([from]) => from.trim() !== "");
  if (valid.length === 0) {
    return text;
  }
  const lookup = new Map(valid);
  const pattern = [...lookup.keys()]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join("|");
  return text.replace(new RegExp(pattern, "g"), (match) => lookup.get(match) ?? match);
}
