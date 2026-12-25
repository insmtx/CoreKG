import { AppError } from "@corekg/framework";

const TAG_NAME_MAX = 64;

export function normalizeTagName(raw: unknown): string {
  const name = String(raw ?? "").trim();
  if (name === "" || [...name].length > TAG_NAME_MAX) {
    throw new AppError("invalid_argument", 400, "tag_name_invalid");
  }
  return name;
}

/** A tag group (legacy `kecore_tag_group`); tags hang off it. */
export interface TagGroup {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  name: string;
  createdAt: Date;
}

export interface Tag {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  groupId: number;
  name: string;
  createdAt: Date;
}

export interface TagWithGroup extends Tag {
  groupPublicId: string;
  groupName: string;
}

/** One node of the legacy `forest.GetTagTree`: a group and its active tags. */
export interface TagTreeNode {
  group: TagGroup;
  tags: Tag[];
}
