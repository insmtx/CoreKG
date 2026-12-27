import { z } from "zod";

/**
 * Candidate evidence verification shared by worker, API and (later) frontend
 * (design §6.4, Task 2.4). Offsets are Unicode Code Point offsets with
 * half-open `[start, end)` semantics — never UTF-16 `.length`/`.slice`.
 * Browser-safe: hashing lives server-side (extraction's sha256Hex).
 */

export function codePointLength(text: string): number {
  return Array.from(text).length;
}

export function codePointSlice(text: string, start: number, end: number): string {
  return Array.from(text).slice(start, end).join("");
}

/** Code-point start of the first exact occurrence, or null when absent/empty. */
export function locateQuote(content: string, quote: string): number | null {
  if (quote === "") return null;
  const haystack = Array.from(content);
  const needle = Array.from(quote);
  if (needle.length > haystack.length) return null;
  for (let start = 0; start <= haystack.length - needle.length; start += 1) {
    let matches = true;
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (haystack[start + offset] !== needle[offset]) {
        matches = false;
        break;
      }
    }
    if (matches) return start;
  }
  return null;
}

export type EvidenceVerificationCode =
  | "invalid_offset"
  | "offset_out_of_range"
  | "quote_mismatch"
  | "quote_not_found"
  | "quote_missing";

export type EvidenceVerificationResult =
  | { ok: true; start_offset: number; end_offset: number }
  | { ok: false; code: EvidenceVerificationCode };

/**
 * Verifies a quote against passage content. With offsets, checks they are
 * non-negative integers, `start < end`, `end <= codePointLength` and the slice
 * equals the quote; without offsets, locates the first exact occurrence.
 */
export function verifyEvidenceSpan(input: {
  passageContent: string;
  quote?: string;
  startOffset?: number;
  endOffset?: number;
}): EvidenceVerificationResult {
  const quote = input.quote;
  if (quote === undefined || quote === "") {
    return { ok: false, code: "quote_missing" };
  }
  const hasStart = input.startOffset !== undefined;
  const hasEnd = input.endOffset !== undefined;
  if (hasStart || hasEnd) {
    const start = input.startOffset;
    const end = input.endOffset;
    if (
      start === undefined ||
      end === undefined ||
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      start >= end
    ) {
      return { ok: false, code: "invalid_offset" };
    }
    if (end > codePointLength(input.passageContent)) {
      return { ok: false, code: "offset_out_of_range" };
    }
    if (codePointSlice(input.passageContent, start, end) !== quote) {
      return { ok: false, code: "quote_mismatch" };
    }
    return { ok: true, start_offset: start, end_offset: end };
  }
  const start = locateQuote(input.passageContent, quote);
  if (start === null) {
    return { ok: false, code: "quote_not_found" };
  }
  return { ok: true, start_offset: start, end_offset: start + codePointLength(quote) };
}

/** One verified quote location inside a specific parsed document version. */
export const evidenceSpanSchema = z
  .strictObject({
    document_version_id: z.string().min(1),
    passage_public_id: z.string().min(1),
    /** sha256 hex of passage.content; passages carry no content_hash column. */
    passage_content_hash: z.string().regex(/^[0-9a-f]{64}$/),
    quote: z.string().min(1),
    start_offset: z.number().int().nonnegative(),
    end_offset: z.number().int().positive(),
  })
  .refine((span) => span.start_offset < span.end_offset, {
    message: "start_offset must be less than end_offset",
  });
export type EvidenceSpan = z.infer<typeof evidenceSpanSchema>;

/** Wire-safe validation error; internal numeric ids never appear (rule_id excepted). */
export const candidateValidationErrorSchema = z.strictObject({
  code: z.string().min(1),
  field: z.string().optional(),
  message: z.string().optional(),
  rule_id: z.number().int().optional(),
  rule_kind: z.string().optional(),
  object_type: z.enum(["entity", "relation", "fact", "event"]).optional(),
});
export type CandidateValidationError = z.infer<typeof candidateValidationErrorSchema>;

/** Evidence verification failures clear the candidate's passage evidence ids. */
export const EVIDENCE_ERROR_CODES: ReadonlySet<string> = new Set([
  "quote_missing",
  "quote_not_found",
  "quote_mismatch",
  "invalid_offset",
  "offset_out_of_range",
  "passage_not_found",
  "passage_scope_mismatch",
  "passage_hash_mismatch",
]);
