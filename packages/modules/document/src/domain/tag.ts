/** A tag group (V2 `kecore_tag_group`); tags hang off it. */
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

/** One node of V2's `forest.GetTagTree`: a group and its active tags. */
export interface TagTreeNode {
  group: TagGroup;
  tags: Tag[];
}
