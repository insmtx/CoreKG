import { graphObjectSnapshotSchema, type GraphObjectSnapshot } from "@corekg/contracts";
import type { Id } from "@corekg/shared";

export { graphObjectSnapshotSchema };
export type { GraphObjectSnapshot };

export type EntitySnapshot = Extract<GraphObjectSnapshot, { target_type: "entity" }>;
export type RelationSnapshot = Extract<GraphObjectSnapshot, { target_type: "relation" }>;
export type FactSnapshot = Extract<GraphObjectSnapshot, { target_type: "fact" }>;
export type EventSnapshot = Extract<GraphObjectSnapshot, { target_type: "event" }>;

/**
 * Reads one graph object's full versioned snapshot inside the caller's
 * transaction (Task 2.5). Returns null when the row is absent; visibility/ACL
 * filtering is not applied — snapshots are internal audit material.
 */
export interface GraphObjectSnapshotReader {
  entity(orgId: Id, id: Id): Promise<EntitySnapshot | null>;
  relation(orgId: Id, id: Id): Promise<RelationSnapshot | null>;
  fact(orgId: Id, id: Id): Promise<FactSnapshot | null>;
  event(orgId: Id, id: Id): Promise<EventSnapshot | null>;
}
