import { z } from "zod";

export const tagGroupCreateSchema = z.object({
  name: z.string().min(1).max(64),
  namespace_id: z.string().min(1).optional(),
});

export const tagCreateSchema = z.object({
  name: z.string().min(1).max(64),
  group_id: z.string().min(1),
  namespace_id: z.string().min(1).optional(),
});

export const documentTagsSchema = z.object({
  tag_ids: z.array(z.string().min(1)).max(50),
});

export type TagGroupCreateRequest = z.infer<typeof tagGroupCreateSchema>;
export type TagCreateRequest = z.infer<typeof tagCreateSchema>;
export type DocumentTagsRequest = z.infer<typeof documentTagsSchema>;

export interface TagGroupResponse {
  id: string;
  name: string;
  namespace_id?: string;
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
  namespace_id?: string;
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
