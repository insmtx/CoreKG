import type { GraphObjectSnapshotReader } from "../../src/application/graph-object-snapshot.js";

/** Snapshot fake for unit scopes: no row reads, snapshots stay null. */
export function fakeSnapshots(): GraphObjectSnapshotReader {
  return {
    entity: async () => null,
    relation: async () => null,
    fact: async () => null,
    event: async () => null,
  };
}
