import { z } from "zod";

export const tagGroupCreateSchema = z.object({
  name: z.string().min(1).max(64),
  namespace_id: z.string().min(1),
});

export const tagGroupUpdateSchema = z.object({
  name: z.string().min(1).max(64),
  namespace_id: z.string().min(1),
});

export const tagCreateSchema = z.object({
  name: z.string().min(1).max(64),
  group_id: z.string().min(1),
  namespace_id: z.string().min(1),
});

export const tagUpdateSchema = z.object({
  name: z.string().min(1).max(64),
  group_id: z.string().min(1),
  namespace_id: z.string().min(1),
});

export const documentTagsSchema = z.object({
  tag_ids: z.array(z.string().min(1)).max(50),
});

export const tagImportPreviewSchema = z.object({
  namespace_id: z.string().min(1),
  text: z.string().trim().min(1).max(20_000),
});

export const tagBulkCreateSchema = z.object({
  namespace_id: z.string().min(1),
  items: z
    .array(
      z.object({
        group: z.string().min(1).max(64),
        name: z.string().min(1).max(64),
      }),
    )
    .min(1)
    .max(200),
});

export type TagGroupCreateRequest = z.infer<typeof tagGroupCreateSchema>;
export type TagGroupUpdateRequest = z.infer<typeof tagGroupUpdateSchema>;
export type TagCreateRequest = z.infer<typeof tagCreateSchema>;
export type TagUpdateRequest = z.infer<typeof tagUpdateSchema>;
export type DocumentTagsRequest = z.infer<typeof documentTagsSchema>;
export type TagImportPreviewRequest = z.infer<typeof tagImportPreviewSchema>;
export type TagBulkCreateRequest = z.infer<typeof tagBulkCreateSchema>;

export interface TagImportPreviewItem {
  group: string;
  name: string;
  status: "ready" | "duplicate" | "invalid";
  reason?: string;
}

export interface TagImportPreviewResponse {
  items: TagImportPreviewItem[];
  total: number;
}

export interface TagBulkCreateResponse {
  created: number;
}

export interface TagGroupResponse {
  id: string;
  name: string;
  namespace_id: string;
  created_at: string;
}

export interface TagGroupListResponse {
  items: TagGroupResponse[];
  total: number;
}

export interface TagResponse {
  id: string;
  name: string;
  group_id: string;
  group_name: string;
  namespace_id: string;
  created_at: string;
}

export interface TagListResponse {
  items: TagResponse[];
  total: number;
}

export interface TagTreeGroupResponse {
  id: string;
  name: string;
  tags: Array<{ id: string; name: string }>;
}

export interface TagTreeResponse {
  groups: TagTreeGroupResponse[];
}

export interface DocumentTagsResponse {
  tag_ids: string[];
}

export const tagGroupResponseSchema: z.ZodType<TagGroupResponse> = z.object({
  id: z.string(),
  name: z.string(),
  namespace_id: z.string(),
  created_at: z.string(),
});

export const tagGroupListResponseSchema: z.ZodType<TagGroupListResponse> = z.object({
  items: z.array(tagGroupResponseSchema),
  total: z.number(),
});

export const tagResponseSchema: z.ZodType<TagResponse> = z.object({
  id: z.string(),
  name: z.string(),
  group_id: z.string(),
  group_name: z.string(),
  namespace_id: z.string(),
  created_at: z.string(),
});

export const tagListResponseSchema: z.ZodType<TagListResponse> = z.object({
  items: z.array(tagResponseSchema),
  total: z.number(),
});

export const documentTagsResponseSchema: z.ZodType<DocumentTagsResponse> = z.object({
  tag_ids: z.array(z.string()),
});
