import { AppError, withTransaction, type Db } from "@corekg/framework";
import type { Tag, TagGroup, TagTreeNode, TagWithGroup } from "../domain/tag.js";
import type {
  ListGroupsInput,
  ListTagsInput,
  TagRepository,
} from "./ports.js";

const NAME_MAX = 64;
const MAX_TAGS_PER_DOCUMENT = 50;

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);
const notFound = (message: string): AppError => new AppError("not_found", 404, message);
const conflict = (message: string): AppError => new AppError("conflict", 409, message);

function nameOf(raw: unknown): string {
  const name = String(raw ?? "").trim();
  if (name === "" || [...name].length > NAME_MAX) {
    throw invalid("tag_name_invalid");
  }
  return name;
}

/** The unique (namespace, name) indexes are the source of truth for duplicates. */
function translate(error: unknown): never {
  if (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: string }).code === "23505"
  ) {
    throw conflict("tag_name_exists");
  }
  throw error;
}

export class TagService {
  constructor(
    private readonly db: Db,
    private readonly repository: TagRepository,
  ) {}

  listGroups(input: ListGroupsInput): Promise<TagGroup[]> {
    return this.repository.listGroups(input);
  }

  countGroups(orgId: number, namespaceId: number, name?: string): Promise<number> {
    return this.repository.countGroups(orgId, namespaceId, name);
  }

  async createGroup(
    orgId: number,
    namespaceId: number,
    createdBy: number,
    name: unknown,
  ): Promise<TagGroup> {
    try {
      return await this.repository.createGroup(orgId, namespaceId, createdBy, nameOf(name));
    } catch (error) {
      return translate(error);
    }
  }

  async renameGroup(
    orgId: number,
    namespaceId: number,
    publicId: string,
    name: unknown,
  ): Promise<TagGroup> {
    const group = await this.groupOf(orgId, namespaceId, publicId);
    const renamed = nameOf(name);
    try {
      if (!(await this.repository.renameGroup(orgId, namespaceId, group.id, renamed))) {
        throw notFound("tag_group_not_found");
      }
    } catch (error) {
      return translate(error);
    }
    return { ...group, name: renamed };
  }

  async deleteGroup(orgId: number, namespaceId: number, publicId: string): Promise<void> {
    const group = await this.groupOf(orgId, namespaceId, publicId);
    if (!(await this.repository.deleteGroup(orgId, namespaceId, group.id))) {
      throw notFound("tag_group_not_found");
    }
  }

  getGroup(orgId: number, namespaceId: number, publicId: string): Promise<TagGroup> {
    return this.groupOf(orgId, namespaceId, publicId);
  }

  listTags(input: ListTagsInput): Promise<TagWithGroup[]> {
    return this.repository.listTags(input);
  }

  countTags(
    orgId: number,
    namespaceId: number,
    name?: string,
    groupId?: number,
  ): Promise<number> {
    return this.repository.countTags(orgId, namespaceId, name, groupId);
  }

  async createTag(input: {
    orgId: number;
    namespaceId: number;
    createdBy: number;
    groupPublicId: string;
    name: unknown;
  }): Promise<TagWithGroup> {
    const group = await this.groupOf(input.orgId, input.namespaceId, input.groupPublicId);
    let tag: Tag;
    try {
      tag = await this.repository.createTag(
        input.orgId,
        input.namespaceId,
        input.createdBy,
        group.id,
        nameOf(input.name),
      );
    } catch (error) {
      return translate(error);
    }
    return {
      ...tag,
      groupPublicId: group.publicId,
      groupName: group.name,
    };
  }

  async updateTag(input: {
    orgId: number;
    namespaceId: number;
    publicId: string;
    name: unknown;
    groupPublicId: string;
  }): Promise<TagWithGroup> {
    const tag = await this.tagOf(input.orgId, input.namespaceId, input.publicId);
    const group = await this.groupOf(input.orgId, input.namespaceId, input.groupPublicId);
    const name = nameOf(input.name);
    try {
      if (
        !(await this.repository.updateTag(input.orgId, input.namespaceId, tag.id, {
          name,
          groupId: group.id,
        }))
      ) {
        throw notFound("tag_not_found");
      }
    } catch (error) {
      return translate(error);
    }
    return {
      ...tag,
      name,
      groupId: group.id,
      groupPublicId: group.publicId,
      groupName: group.name,
    };
  }

  async deleteTag(orgId: number, namespaceId: number, publicId: string): Promise<void> {
    const tag = await this.tagOf(orgId, namespaceId, publicId);
    if (!(await this.repository.deleteTag(orgId, namespaceId, tag.id))) {
      throw notFound("tag_not_found");
    }
  }

  tree(orgId: number, namespaceId: number): Promise<TagTreeNode[]> {
    return this.repository.tree(orgId, namespaceId);
  }

  /** Replaces the whole tag set of one document; tags must belong to its namespace. */
  async setDocumentTags(input: {
    orgId: number;
    namespaceId: number;
    documentId: number;
    tagPublicIds: string[];
  }): Promise<Tag[]> {
    const unique = [...new Set(input.tagPublicIds)];
    if (unique.length > MAX_TAGS_PER_DOCUMENT) {
      throw invalid("too_many_tags");
    }
    const tags = await this.repository.resolveTagIds(
      input.orgId,
      input.namespaceId,
      unique,
    );
    if (tags.length !== unique.length) {
      throw invalid("tag_not_found");
    }
    await withTransaction(this.db, (trx) =>
      this.repository.replaceDocumentTags(
        trx,
        input.orgId,
        input.namespaceId,
        input.documentId,
        tags.map((tag) => tag.id),
      ),
    );
    return tags.sort((a, b) => a.name.localeCompare(b.name));
  }

  tagsOfDocuments(orgId: number, documentIds: number[]): Promise<Map<number, Tag[]>> {
    return this.repository.tagsOfDocuments(orgId, documentIds);
  }

  private async groupOf(
    orgId: number,
    namespaceId: number,
    publicId: string,
  ): Promise<TagGroup> {
    const group = await this.repository.findGroup(orgId, namespaceId, publicId);
    if (group === undefined) {
      throw notFound("tag_group_not_found");
    }
    return group;
  }

  private async tagOf(
    orgId: number,
    namespaceId: number,
    publicId: string,
  ): Promise<Tag> {
    const tag = await this.repository.findTag(orgId, namespaceId, publicId);
    if (tag === undefined) {
      throw notFound("tag_not_found");
    }
    return tag;
  }
}
