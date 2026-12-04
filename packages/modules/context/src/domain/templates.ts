export const CONTEXT_TASK_TYPES = ["qa", "after_sales"] as const;
export type ContextTaskType = (typeof CONTEXT_TASK_TYPES)[number];

export interface ContextSubject {
  type: string;
  name: string;
}

/** Only the fields the weights read; retrieval items are structurally larger. */
export interface ContextScoreInput {
  content: string;
  createdAt?: Date | undefined;
  scores: { final: number };
}

export interface ContextTemplate {
  /** Words appended to the subject names to shape the search query. */
  keywords: string[];
  /** Weighted score; larger is better and deterministic for the same input. */
  score(item: ContextScoreInput, subjects: ContextSubject[], now: Date): number;
}

const DAY_MS = 86_400_000;

/** 1 for today, decaying with a 30-day half-life-ish curve. */
function recency(createdAt: Date | undefined, now: Date): number {
  if (createdAt === undefined) {
    return 0.5;
  }
  const days = Math.max(0, (now.getTime() - createdAt.getTime()) / DAY_MS);
  return 1 / (1 + days / 30);
}

const templates: Record<ContextTaskType, ContextTemplate> = {
  qa: {
    keywords: ["文档", "知识库"],
    score: (item, _subjects, now) => 0.6 * item.scores.final + 0.4 * recency(item.createdAt, now),
  },
  after_sales: {
    keywords: ["售后", "产品"],
    score: (item, subjects) => {
      const matched = subjects.some(
        (subject) => subject.name !== "" && item.content.includes(subject.name),
      );
      return 0.8 * item.scores.final + 0.2 * (matched ? 1 : 0);
    },
  },
};

export function templateOf(type: string): ContextTemplate | undefined {
  return type in templates ? templates[type as ContextTaskType] : undefined;
}
