import { createHash } from "node:crypto";
import { z } from "zod";

/**
 * One JSONL evaluation line. `filters` is required by the dataset format even
 * when empty; `forbidden_ids` marks ids that must never appear in results
 * (permission-leakage negatives). An empty `gold_ids` marks a no-gold query.
 */
export const evaluationDatasetLineSchema = z.object({
  query: z.string().trim().min(1),
  namespace_ids: z.array(z.string().min(1)).min(1),
  filters: z.record(z.string(), z.unknown()),
  gold_ids: z.array(z.string().min(1)),
  expected_evidence: z.array(z.string().min(1)),
  forbidden_ids: z.array(z.string().min(1)).optional(),
  mode: z.enum(["semantic", "exact", "fast", "adaptive", "agentic"]).optional(),
});

export type EvaluationDatasetItem = z.infer<typeof evaluationDatasetLineSchema>;

export interface ParsedEvaluationDataset {
  items: EvaluationDatasetItem[];
  hash: string;
}

export class DatasetValidationError extends Error {
  constructor(
    readonly lineNumber: number,
    message: string,
  ) {
    super(lineNumber > 0 ? `line ${lineNumber}: ${message}` : message);
    this.name = "DatasetValidationError";
  }
}

export function parseEvaluationDataset(jsonl: string): ParsedEvaluationDataset {
  const items: EvaluationDatasetItem[] = [];
  const lines = jsonl.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const raw = lines[index] ?? "";
    if (raw.trim() === "") {
      continue;
    }
    let decoded: unknown;
    try {
      decoded = JSON.parse(raw);
    } catch {
      throw new DatasetValidationError(lineNumber, "invalid JSON");
    }
    const parsed = evaluationDatasetLineSchema.safeParse(decoded);
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
        .join("; ");
      throw new DatasetValidationError(lineNumber, issues);
    }
    items.push(parsed.data);
  }
  if (items.length === 0) {
    throw new DatasetValidationError(0, "dataset is empty");
  }
  return { items, hash: hashDatasetItems(items) };
}

export function hashDatasetItems(items: EvaluationDatasetItem[]): string {
  return createHash("sha256").update(JSON.stringify(canonicalize(items))).digest("hex");
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).sort(([left], [right]) =>
      left.localeCompare(right),
    );
    return Object.fromEntries(
      entries.map(([key, entry]) => [key, canonicalize(entry)]),
    );
  }
  return value;
}
