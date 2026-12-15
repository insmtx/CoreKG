export const LEXICON_KINDS = ["synonym", "major"] as const;
export type LexiconKind = (typeof LEXICON_KINDS)[number];

/** A root synonym group or industry term; synonyms carry child words. */
export interface LexiconEntry {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  kind: LexiconKind;
  word: string;
  description: string;
  parentId: number | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface SynonymGroup extends LexiconEntry {
  children: LexiconEntry[];
}
