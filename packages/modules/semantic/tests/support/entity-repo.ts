import type { EntityRepository, EntityTransactions } from "../../src/application/ports.js";
import type { EntityAlias } from "../../src/domain/entity.js";
import { fakeSnapshots } from "./snapshots.js";

type AliasMethods = Pick<
  EntityRepository,
  "listAliases" | "findAliasByPublicId" | "findAliasByNormalized" | "insertAlias" | "deleteAlias"
>;

/** In-memory alias methods for fake EntityRepository literals. */
export function fakeAliasMethods(): AliasMethods {
  const aliases: EntityAlias[] = [];
  let nextId = 900;
  return {
    async listAliases(entityId) {
      return aliases.filter((a) => a.entityId === entityId);
    },
    async findAliasByPublicId(orgId, publicId) {
      return aliases.find((a) => a.orgId === orgId && a.publicId === publicId);
    },
    async findAliasByNormalized(namespaceId, normalizedAlias) {
      return aliases.find((a) => a.namespaceId === namespaceId && a.normalizedAlias === normalizedAlias);
    },
    async insertAlias(input) {
      const clash = aliases.some(
        (a) => a.namespaceId === input.namespaceId && a.normalizedAlias === input.normalizedAlias,
      );
      if (clash) return undefined;
      nextId += 1;
      const alias: EntityAlias = {
        id: nextId,
        publicId: `als${nextId}`,
        ...input,
        createdAt: new Date("2026-12-27T00:00:00Z"),
      };
      aliases.push(alias);
      return alias;
    },
    async deleteAlias(id) {
      const index = aliases.findIndex((a) => a.id === id);
      if (index === -1) return false;
      aliases.splice(index, 1);
      return true;
    },
  };
}

/** Transaction fake: same repository, no rollback, events dropped. */
export function fakeEntityTransactions(repo: EntityRepository): EntityTransactions {
  return {
    run: (fn) =>
      fn({
        entities: repo,
        publish: async () => true,
        publishRecord: async () => undefined,
        snapshots: fakeSnapshots(),
        deleteEvidenceLinks: async () => undefined,
      }),
  };
}

type EntityWriteMethods = Pick<EntityRepository, "lockByPublicId" | "countReferences" | "delete" | "setStatus">;

/**
 * Stub delete/lock methods for fake EntityRepository literals that do not
 * exercise hard delete (real-PG suites cover that path).
 */
export function fakeEntityWriteMethods(): EntityWriteMethods {
  return {
    async lockByPublicId() {
      return undefined;
    },
    async countReferences() {
      return {
        relations: 0, facts: 0, events: 0, mergedInto: 0,
        resolutionCandidates: 0, merges: 0, splits: 0,
      };
    },
    async delete() {
      return false;
    },
    async setStatus() {
      return undefined;
    },
  };
}
