import { AppError } from "@corekg/framework";

export type QaPairStatus = "active" | "disabled";

const MAX_QUESTION = 4000;
const MAX_ANSWER = 200_000;

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);

export function normalizeQuestion(raw: unknown): string {
  if (typeof raw !== "string" || raw.trim() === "") {
    throw invalid("question_required");
  }
  const question = raw.trim();
  if (question.length > MAX_QUESTION) {
    throw invalid("question_too_long");
  }
  return question;
}

export function normalizeAnswer(raw: unknown): string {
  if (typeof raw !== "string" || raw.trim() === "") {
    throw invalid("answer_required");
  }
  const answer = raw.trim();
  if (answer.length > MAX_ANSWER) {
    throw invalid("answer_too_long");
  }
  return answer;
}

/**
 * A knowledge-base question/answer. Child rows only carry a question and point
 * at the main row; they are alternative phrasings, not separate answers.
 */
export interface QaPair {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  parentId: number | null;
  question: string;
  answer: string;
  sourceFrom: string;
  sourceDocumentPublicId: string | null;
  sourceSheetPublicId: string | null;
  sourceRow: number | null;
  status: QaPairStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface QaPairWithChildren extends QaPair {
  subQuestions: QaPair[];
}
