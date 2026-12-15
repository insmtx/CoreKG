import { z } from "zod";

export const namespaceCreateSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).optional(),
});

export const namespaceUpdateSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(2000).optional(),
});

export const namespaceResponseSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  description: z.string(),
  status: z.string(),
  created_at: z.string(),
  is_admin: z.boolean(),
});

export const namespaceListResponseSchema = z.object({
  items: z.array(namespaceResponseSchema),
  nextCursor: z.string().nullable(),
});

export type NamespaceCreateRequest = z.infer<typeof namespaceCreateSchema>;
export type NamespaceUpdateRequest = z.infer<typeof namespaceUpdateSchema>;
export type NamespaceResponse = z.infer<typeof namespaceResponseSchema>;
export type NamespaceListResponse = z.infer<typeof namespaceListResponseSchema>;
