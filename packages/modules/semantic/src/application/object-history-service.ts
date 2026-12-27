import { AppError } from "@corekg/framework";
import type { AuthorizedGraphReadContext, GraphReadContextAuthority } from "@corekg/permission";
import type { Id } from "@corekg/shared";
import type { PublishRecordView } from "./graph-query-ports.js";
import type {
  EntityRepository,
  EventRepository,
  EventRevisionView,
  FactRepository,
  FactRevisionView,
  ReadScope,
  RelationRepository,
  SourceCandidateItem,
  SourceCandidateReader,
} from "./ports.js";

export type HistoryTargetType = "entity" | "relation" | "fact" | "event";

/** One merge/split/revert projection touching the target entity. */
export interface ObjectHistoryOperation {
  publicId: string;
  operationType: string;
  changeAction: string;
  beforeVersion: number | null;
  afterVersion: number | null;
  revertStatus: string;
  createdAt: Date;
}

export interface ObjectHistory {
  targetType: HistoryTargetType;
  publishRecords: PublishRecordView[];
  revisions: Array<FactRevisionView | EventRevisionView>;
  entityOperations: ObjectHistoryOperation[];
  sourceCandidates: SourceCandidateItem[];
}

/** History-specific reads; records newest first, operations by change row. */
export interface ObjectHistoryRepository {
  publishRecordsFor(input: {
    orgId: Id;
    namespaceId: Id;
    targetType: HistoryTargetType;
    targetPublicId: string;
    limit: number;
  }): Promise<PublishRecordView[]>;
  entityOperationsFor(input: {
    orgId: Id;
    namespaceId: Id;
    targetPublicId: string;
    limit: number;
  }): Promise<ObjectHistoryOperation[]>;
  /** Namespace of the newest publish record; resolves deleted objects. */
  latestRecordNamespace(
    orgId: Id,
    targetType: HistoryTargetType,
    targetPublicId: string,
  ): Promise<Id | undefined>;
}

const REPO_KEY = {
  entity: "entities",
  relation: "relations",
  fact: "facts",
  event: "events",
} as const;

/**
 * Aggregates the processing history of one graph object: publish records,
 * fact/event revisions, entity merge/split operations and source candidates.
 * Read-only; the caller's verified read context scopes every query. Deleted
 * objects stay readable through their publish records (design §6.6).
 */
export class ObjectHistoryService {
  constructor(
    private readonly history: ObjectHistoryRepository,
    private readonly repos: {
      entities: EntityRepository;
      relations: RelationRepository;
      facts: FactRepository;
      events: EventRepository;
    },
    private readonly authority: GraphReadContextAuthority,
    private readonly sourceCandidates?: SourceCandidateReader,
  ) {}

  /** Resolve the object's namespace from the live row, else its latest record. */
  async resolveNamespace(
    orgId: Id,
    targetType: HistoryTargetType,
    publicId: string,
  ): Promise<Id | undefined> {
    const row = await this.repos[REPO_KEY[targetType]].findByPublicId(orgId, publicId);
    if (row !== undefined) return row.namespaceId;
    return this.history.latestRecordNamespace(orgId, targetType, publicId);
  }

  async get(
    ctx: AuthorizedGraphReadContext,
    targetType: HistoryTargetType,
    publicId: string,
    input: { limit?: number },
  ): Promise<ObjectHistory> {
    const limit = input.limit ?? 50;
    const readScope: ReadScope = {
      namespaceId: ctx.namespaceId,
      readFilter: this.authority.verify(ctx, { orgId: ctx.orgId, namespaceId: ctx.namespaceId }),
      caller: ctx.caller,
    };
    const repo = this.repos[REPO_KEY[targetType]];
    const row = await repo.findByPublicId(ctx.orgId, publicId, readScope);
    if (row === undefined) {
      // A live-but-invisible row (ACL deny / cross-namespace) must 404; only a
      // genuinely deleted object falls back to its publish records.
      const unscoped = await repo.findByPublicId(ctx.orgId, publicId);
      if (unscoped !== undefined) {
        throw new AppError("not_found", 404, `${targetType} not found`);
      }
      const records = await this.history.publishRecordsFor({
        orgId: ctx.orgId,
        namespaceId: ctx.namespaceId,
        targetType,
        targetPublicId: publicId,
        limit,
      });
      if (records.length === 0) {
        throw new AppError("not_found", 404, `${targetType} not found`);
      }
      return {
        targetType,
        publishRecords: records,
        revisions: [],
        entityOperations:
          targetType === "entity"
            ? await this.history.entityOperationsFor({
                orgId: ctx.orgId,
                namespaceId: ctx.namespaceId,
                targetPublicId: publicId,
                limit,
              })
            : [],
        sourceCandidates: await this.candidates(ctx, targetType, publicId),
      };
    }

    const publishRecords = await this.history.publishRecordsFor({
      orgId: ctx.orgId,
      namespaceId: ctx.namespaceId,
      targetType,
      targetPublicId: publicId,
      limit,
    });
    const revisions = await this.revisions(ctx, targetType, row.id, readScope, limit);
    const entityOperations =
      targetType === "entity"
        ? await this.history.entityOperationsFor({
            orgId: ctx.orgId,
            namespaceId: ctx.namespaceId,
            targetPublicId: publicId,
            limit,
          })
        : [];
    return {
      targetType,
      publishRecords,
      revisions,
      entityOperations,
      sourceCandidates: await this.candidates(ctx, targetType, publicId),
    };
  }

  private async revisions(
    ctx: AuthorizedGraphReadContext,
    targetType: HistoryTargetType,
    targetId: Id,
    readScope: ReadScope,
    limit: number,
  ): Promise<Array<FactRevisionView | EventRevisionView>> {
    if (targetType === "fact") {
      const page = await this.repos.facts.listRevisions({
        orgId: ctx.orgId,
        namespaceId: ctx.namespaceId,
        factId: targetId,
        subjectId: undefined,
        predicate: undefined,
        asOf: undefined,
        recordedAsOf: undefined,
        history: true,
        includeDeprecated: true,
        cursor: undefined,
        limit,
        readFilter: readScope.readFilter,
        caller: ctx.caller,
      });
      return page.items;
    }
    if (targetType === "event") {
      const page = await this.repos.events.listRevisions({
        orgId: ctx.orgId,
        namespaceId: ctx.namespaceId,
        eventId: targetId,
        subjectId: undefined,
        asOf: undefined,
        recordedAsOf: undefined,
        history: true,
        includeDeprecated: true,
        cursor: undefined,
        limit,
        readFilter: readScope.readFilter,
        caller: ctx.caller,
      });
      return page.items;
    }
    return [];
  }

  private async candidates(
    ctx: AuthorizedGraphReadContext,
    targetType: HistoryTargetType,
    publicId: string,
  ): Promise<SourceCandidateItem[]> {
    if (this.sourceCandidates === undefined) return [];
    return this.sourceCandidates.listSourceCandidates({
      orgId: ctx.orgId,
      namespaceId: ctx.namespaceId,
      targetType,
      targetPublicId: publicId,
    });
  }
}
