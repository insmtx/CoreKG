import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { GraphBulkOp, GraphBulkTargetType } from "@corekg/contracts";
import type { Visibility } from "../domain/status.js";
import type { PublishRecordActorType } from "./knowledge-transactions.js";
import type { EntityService } from "./entity-service.js";
import type { RelationService } from "./relation-service.js";
import type { FactService } from "./fact-service.js";
import type { EventService } from "./event-service.js";
import type {
  EntityRepository,
  EventRepository,
  FactRepository,
  RelationRepository,
} from "./ports.js";

/** Objects a blocked operation would break; reasons are human-readable. */
export interface BulkAffected {
  targetType: GraphBulkTargetType;
  publicId: string;
  reasons: string[];
}

export interface BulkItemCheck {
  code: string;
  message: string;
  affected: BulkAffected[];
}

export interface BulkPreviewItem {
  publicId: string;
  executable: boolean;
  code: string | null;
  message: string | null;
  affected: BulkAffected[];
}

export interface BulkFailure {
  publicId: string;
  code: string;
  message: string;
  affected: BulkAffected[];
}

export interface GraphBulkInput {
  orgId: Id;
  namespaceId: Id;
  op: GraphBulkOp;
  targetType: GraphBulkTargetType;
  ids: string[];
  patch?: { visibility?: Visibility | undefined; class?: string | undefined };
}

export interface GraphBulkServiceDeps {
  entities: EntityService;
  relations: RelationService;
  facts: FactService;
  events: EventService;
  /** Write-side unscoped lookups for preview/precheck (no ACL: write path). */
  entityRepo: EntityRepository;
  relationRepo: RelationRepository;
  factRepo: FactRepository;
  eventRepo: EventRepository;
}

/**
 * Bulk preview/execute (Task 3.1). Every write goes through the per-object
 * service so publish_record snapshots and outbox events stay authoritative.
 * update_visibility/update_class default to partial; deprecate/delete default
 * to all-or-nothing precheck, `mode:"partial"` opts into per-item details.
 */
export class GraphBulkService {
  constructor(private readonly deps: GraphBulkServiceDeps) {}

  async preview(input: GraphBulkInput): Promise<{
    op: GraphBulkOp;
    targetType: GraphBulkTargetType;
    items: BulkPreviewItem[];
  }> {
    const items: BulkPreviewItem[] = [];
    for (const publicId of input.ids) {
      const check = await this.checkItem(input, publicId);
      items.push({
        publicId,
        executable: check === undefined,
        code: check?.code ?? null,
        message: check?.message ?? null,
        affected: check?.affected ?? [],
      });
    }
    return { op: input.op, targetType: input.targetType, items };
  }

  async execute(input: GraphBulkInput & {
    mode?: "partial";
    actorId: Id;
    actorType?: PublishRecordActorType;
  }): Promise<{ succeeded: string[]; failed: BulkFailure[] }> {
    const partialByDefault = input.op === "update_visibility" || input.op === "update_class";
    if (input.mode !== "partial" && !partialByDefault) {
      const blocked: BulkFailure[] = [];
      for (const publicId of input.ids) {
        const check = await this.checkItem(input, publicId);
        if (check !== undefined) blocked.push({ publicId, ...check });
      }
      if (blocked.length > 0) {
        throw new AppError("bulk_blocked", 409, "bulk operation blocked", {
          failed: blocked.map((item) => ({
            public_id: item.publicId,
            code: item.code,
            message: item.message,
            affected: item.affected.map(snakeAffected),
          })),
        });
      }
    }
    // shortcut: bulk precheck and per-item transactions are not one atomic transaction; upgrade to a shared transaction scope if atomic batches are required
    const succeeded: string[] = [];
    const failed: BulkFailure[] = [];
    for (const publicId of input.ids) {
      try {
        await this.applyItem(input, publicId);
        succeeded.push(publicId);
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        failed.push({
          publicId,
          code: error.code,
          message: error.message,
          affected: affectedFromDetails(error.details),
        });
      }
    }
    return { succeeded, failed };
  }

  /** Structural guards shared by preview and the all-or-nothing precheck. */
  private async checkItem(input: GraphBulkInput, publicId: string): Promise<BulkItemCheck | undefined> {
    const { orgId, namespaceId } = input;
    if (input.targetType === "entity") {
      const entity = await this.deps.entityRepo.findByPublicId(orgId, publicId);
      if (entity === undefined || entity.namespaceId !== namespaceId) {
        return { code: "not_found", message: "entity not found", affected: [] };
      }
      if (entity.mergedInto !== null) {
        return { code: "conflict_state", message: "entity is merged", affected: [] };
      }
      if (input.op === "delete") {
        const refs = await this.deps.entityRepo.countReferences(entity.id);
        const total =
          refs.relations + refs.facts + refs.events + refs.mergedInto +
          refs.resolutionCandidates + refs.merges + refs.splits;
        if (total > 0) {
          return {
            code: "object_in_use",
            message:
              `entity is still referenced (relations: ${refs.relations}, facts: ${refs.facts}, ` +
              `events: ${refs.events}, merged_into: ${refs.mergedInto}, ` +
              `resolution_candidates: ${refs.resolutionCandidates}, entity_merges: ${refs.merges}, ` +
              `entity_splits: ${refs.splits})`,
            affected: [],
          };
        }
      }
    } else if (input.targetType === "relation") {
      const relation = await this.deps.relationRepo.findByPublicId(orgId, publicId);
      if (relation === undefined || relation.namespaceId !== namespaceId) {
        return { code: "not_found", message: "relation not found", affected: [] };
      }
    } else if (input.targetType === "fact") {
      const fact = await this.deps.factRepo.findByPublicId(orgId, publicId);
      if (fact === undefined || fact.namespaceId !== namespaceId) {
        return { code: "not_found", message: "fact not found", affected: [] };
      }
    } else {
      const event = await this.deps.eventRepo.findByPublicId(orgId, publicId);
      if (event === undefined || event.namespaceId !== namespaceId) {
        return { code: "not_found", message: "event not found", affected: [] };
      }
    }
    if (input.op === "update_class") {
      if (input.patch?.class === undefined) {
        return { code: "invalid_argument", message: "update_class requires patch.class", affected: [] };
      }
      const check = await this.deps.entities.checkClassChange({
        orgId,
        namespaceId,
        publicId,
        class: input.patch.class,
      });
      if (check !== undefined) return check;
    }
    if (input.op === "update_visibility" && input.patch?.visibility === undefined) {
      return { code: "invalid_argument", message: "update_visibility requires patch.visibility", affected: [] };
    }
    return undefined;
  }

  private async applyItem(
    input: GraphBulkInput & { actorId: Id; actorType?: PublishRecordActorType },
    publicId: string,
  ): Promise<void> {
    const { orgId, namespaceId, actorId, actorType } = input;
    const scope = { orgId, namespaceId, publicId };
    // EntityService.update merge-redirects to the canonical entity; bulk must
    // refuse merged ids exactly like preview/precheck instead of editing it.
    if (
      input.targetType === "entity" &&
      (input.op === "update_visibility" || input.op === "update_class")
    ) {
      const entity = await this.deps.entityRepo.findByPublicId(orgId, publicId);
      if (entity !== undefined && entity.mergedInto !== null) {
        throw new AppError("conflict_state", 409, "entity is merged");
      }
    }
    if (input.op === "update_visibility") {
      const visibility = input.patch?.visibility;
      if (visibility === undefined) {
        throw new AppError("invalid_argument", 400, "update_visibility requires patch.visibility");
      }
      if (input.targetType === "entity") {
        await this.deps.entities.update({ ...scope, visibility, updatedBy: actorId, ...(actorType === undefined ? {} : { actorType }) });
      } else {
        await this.deps.relations.update({ ...scope, visibility, updatedBy: actorId, ...(actorType === undefined ? {} : { actorType }) });
      }
      return;
    }
    if (input.op === "update_class") {
      const className = input.patch?.class;
      if (className === undefined) {
        throw new AppError("invalid_argument", 400, "update_class requires patch.class");
      }
      await this.deps.entities.update({ ...scope, class: className, updatedBy: actorId, ...(actorType === undefined ? {} : { actorType }) });
      return;
    }
    if (input.op === "deprecate") {
      const deprecate = { ...scope, reason: "bulk deprecate", updatedBy: actorId, ...(actorType === undefined ? {} : { actorType }) };
      if (input.targetType === "entity") await this.deps.entities.deprecate(deprecate);
      else if (input.targetType === "relation") await this.deps.relations.deprecate(deprecate);
      else if (input.targetType === "fact") await this.deps.facts.deprecate(deprecate);
      else await this.deps.events.deprecate(deprecate);
      return;
    }
    const remove = { ...scope, actorId, ...(actorType === undefined ? {} : { actorType }), reason: "" };
    if (input.targetType === "entity") await this.deps.entities.delete(remove);
    else if (input.targetType === "relation") await this.deps.relations.delete(remove);
    else if (input.targetType === "fact") await this.deps.facts.delete(remove);
    else await this.deps.events.delete(remove);
  }
}

function snakeAffected(item: BulkAffected): { target_type: string; public_id: string; reasons: string[] } {
  return { target_type: item.targetType, public_id: item.publicId, reasons: item.reasons };
}

/** class_change_blocked details carry the affected objects; other errors carry none. */
function affectedFromDetails(details: Record<string, unknown> | undefined): BulkAffected[] {
  const raw = details?.["affected"];
  if (!Array.isArray(raw)) return [];
  const affected: BulkAffected[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const targetType = record["target_type"];
    const publicId = record["public_id"];
    const reasons = record["reasons"];
    if (
      (targetType === "entity" || targetType === "relation" || targetType === "fact" || targetType === "event") &&
      typeof publicId === "string" &&
      Array.isArray(reasons) &&
      reasons.every((reason) => typeof reason === "string")
    ) {
      affected.push({ targetType, publicId, reasons: reasons as string[] });
    }
  }
  return affected;
}
