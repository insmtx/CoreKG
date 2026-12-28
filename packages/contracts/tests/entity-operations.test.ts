import { describe, expect, it } from "vitest";
import {
  entityOperationChangeSchema,
  entityOperationDetailSchema,
  entityOperationListSchema,
  entityOperationSummarySchema,
  entitySplitBodySchema,
} from "../src/api/entity-operations.js";

const summary = {
  public_id: "op1",
  operation_type: "merge",
  status: "partially_reverted",
  revert_status: "conflict",
  reason: "same person",
  actor_type: "user",
  actor_public_id: "usr1",
  created_at: "2026-12-27T00:00:00.000000Z",
  reverses_operation_public_id: null,
  reverted_by_operation_public_id: null,
};

describe("entity operation history contracts", () => {
  it("summary carries public ids only", () => {
    expect(entityOperationSummarySchema.safeParse(summary).success).toBe(true);
    expect(entityOperationSummarySchema.safeParse({ ...summary, operation_type: "delete" }).success).toBe(false);
    expect(entityOperationSummarySchema.safeParse({ ...summary, actor_public_id: 9 }).success).toBe(false);
    expect(entityOperationListSchema.safeParse({ items: [summary] }).success).toBe(true);
  });

  it("change rows expose field diffs and object-level revert projections", () => {
    const change = {
      target_type: "relation",
      target_public_id: "rel1",
      action: "retarget",
      before_version: 1,
      after_version: 2,
      revert_status: "conflict",
      revert_result: { diff: { properties: { expected: {}, actual: { note: "edit" } } } },
      diff: { subjectPublicId: { expected: "ent1", actual: "ent2" } },
    };
    expect(entityOperationChangeSchema.safeParse(change).success).toBe(true);
    expect(entityOperationChangeSchema.safeParse({ ...change, revert_status: "failed" }).success).toBe(false);
    expect(
      entityOperationChangeSchema.safeParse({ ...change, diff: { x: { expected: 1 } } }).success,
    ).toBe(false);
    const detail = {
      ...summary,
      changes: [change],
      revert_summary: {
        operation_status: "partially_reverted",
        restored: [{ target_type: "entity", target_public_id: "ent1" }],
        conflicts: [
          {
            target: { target_type: "relation", target_public_id: "rel1" },
            diff: { properties: { expected: {}, actual: { note: "edit" } } },
          },
        ],
      },
    };
    expect(entityOperationDetailSchema.safeParse(detail).success).toBe(true);
    expect(entityOperationDetailSchema.safeParse({ ...summary, changes: [] }).success).toBe(false);
    // The persisted camelCase snapshot shape must never cross the API boundary.
    expect(
      entityOperationDetailSchema.safeParse({
        ...detail,
        revert_summary: { operationStatus: "partially_reverted", restored: [], conflicts: [] },
      }).success,
    ).toBe(false);
    expect(entityOperationDetailSchema.safeParse({ ...detail, revert_summary: null }).success).toBe(true);
    expect(
      entityOperationChangeSchema.safeParse({ ...change, action: "bogus" }).success,
    ).toBe(false);
  });

  it("split body requires names or splits and stays strict", () => {
    expect(entitySplitBodySchema.parse({ names: ["A"], reason: "r" })).toEqual({
      names: ["A"],
      reason: "r",
    });
    const selected = {
      splits: [{ name: "A", relations: ["rel1"], aliases: ["al1"] }],
      reason: "r",
      idempotency_key: "k",
    };
    expect(entitySplitBodySchema.parse(selected)).toEqual(selected);
    expect(entitySplitBodySchema.safeParse({ reason: "r" }).success).toBe(false);
    expect(entitySplitBodySchema.safeParse({ names: [], reason: "r" }).success).toBe(false);
    // `names` and `splits` are mutually exclusive: sending both is ambiguous.
    expect(
      entitySplitBodySchema.safeParse({ names: ["A"], splits: [{ name: "B" }], reason: "r" }).success,
    ).toBe(false);
    expect(entitySplitBodySchema.safeParse({ ...selected, bogus: 1 }).success).toBe(false);
    expect(
      entitySplitBodySchema.safeParse({ splits: [{ name: "A", bogus: 1 }], reason: "r" }).success,
    ).toBe(false);
  });
});
