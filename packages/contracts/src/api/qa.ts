import { z } from "zod";

const questionSchema = z.string().trim().min(1).max(4000);
const answerSchema = z.string().trim().min(1).max(200_000);

export const qaPairCreateSchema = z.object({
  namespace_id: z.string().min(1),
  question: questionSchema,
  answer: answerSchema,
  sub_questions: z.array(questionSchema).max(50).optional(),
});

export const qaPairUpdateSchema = z.object({
  namespace_id: z.string().min(1).optional(),
  question: questionSchema.optional(),
  answer: answerSchema.optional(),
  enabled: z.boolean().optional(),
  sub_questions: z
    .array(
      z.object({
        id: z.string().min(1).optional(),
        question: questionSchema,
        deleted: z.boolean().optional(),
      }),
    )
    .max(50)
    .optional(),
});

export const qaPairBulkCreateSchema = z.object({
  namespace_id: z.string().min(1),
  items: z
    .array(z.object({ question: questionSchema, answer: answerSchema }))
    .min(1)
    .max(200),
});

export const qaPairSetEnabledSchema = z.object({
  namespace_id: z.string().min(1),
  ids: z.array(z.string().min(1)).min(1).max(200),
  enabled: z.boolean(),
});

export const qaPairSmartImportPreviewSchema = z.object({
  namespace_id: z.string().min(1),
  text: z.string().trim().min(1).max(20_000),
});

export const qaPairResponseSchema = z.object({
  id: z.string(),
  question: z.string(),
  answer: z.string(),
  source_from: z.string(),
  enabled: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
  sub_questions: z.array(
    z.object({
      id: z.string(),
      question: z.string(),
      created_at: z.string(),
    }),
  ),
});

export const qaPairListResponseSchema = z.object({
  items: z.array(qaPairResponseSchema),
  total: z.number(),
  offset: z.number(),
  limit: z.number(),
});

export const qaPairImportResponseSchema = z.object({
  items: z.array(z.object({ question: z.string(), answer: z.string() })),
  total: z.number(),
});

export interface QaPairSmartImportPreviewItem {
  question: string;
  answer: string;
  status: "ready" | "duplicate" | "invalid";
  reason?: string;
}

export interface QaPairSmartImportPreviewResponse {
  items: QaPairSmartImportPreviewItem[];
  total: number;
}

export type QaPairSmartImportPreviewRequest = z.infer<typeof qaPairSmartImportPreviewSchema>;
export type QaPairCreateRequest = z.infer<typeof qaPairCreateSchema>;
export type QaPairUpdateRequest = z.infer<typeof qaPairUpdateSchema>;
export type QaPairBulkCreateRequest = z.infer<typeof qaPairBulkCreateSchema>;
export type QaPairSetEnabledRequest = z.infer<typeof qaPairSetEnabledSchema>;
export type QaPairResponse = z.infer<typeof qaPairResponseSchema>;
export type QaPairListResponse = z.infer<typeof qaPairListResponseSchema>;
export type QaPairImportResponse = z.infer<typeof qaPairImportResponseSchema>;
