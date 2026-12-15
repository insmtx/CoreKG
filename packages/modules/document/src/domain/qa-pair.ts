export type QaPairStatus = "active" | "disabled";

/**
 * A knowledge-base question/answer. Child rows only carry a question and point
 * at the main row; they are alternative phrasings, not separate answers.
 */
export interface QaPair {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  /** @deprecated use namespaceId */
  spaceId: number;
  parentId: number | null;
  question: string;
  answer: string;
  sourceFrom: string;
  status: QaPairStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface QaPairWithChildren extends QaPair {
  subQuestions: QaPair[];
}
