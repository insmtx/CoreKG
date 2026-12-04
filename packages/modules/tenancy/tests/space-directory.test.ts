import { describe, expect, it, vi } from "vitest";
import type { Db } from "@corekg/framework";
import type { TenancyRepository } from "../src/application/ports.js";
import { TenancyService } from "../src/application/tenancy-service.js";
import type { Space } from "../src/domain/tenancy.js";
import { createSpaceDirectory } from "../src/space-directory.js";

const space = (id: number, publicId: string): Space => ({
  id,
  publicId,
  orgId: 1,
  workspaceId: 3,
  name: publicId,
  description: "",
  dataSourceType: "standard",
  dataSourceSubtype: "standard",
  type: "team",
  status: "active",
  createdAt: new Date(0),
});
const a = space(4, "sp0000000001");
const b = space(5, "sp0000000002");

const service = (repo: Partial<TenancyRepository>): TenancyService =>
  new TenancyService(repo as unknown as TenancyRepository);

describe("TenancyService.resolveSpaces", () => {
  it("returns internal ids in input order regardless of row order", async () => {
    const result = await service({
      findSpacesByPublicIds: async () => [b, a],
    }).resolveSpaces(1, ["sp0000000001", "sp0000000002"]);
    expect(result).toEqual([4, 5]);
  });

  it("looks up each public id once", async () => {
    const spy = vi.fn(async () => [a]);
    const result = await service({ findSpacesByPublicIds: spy }).resolveSpaces(1, [
      "sp0000000001",
      "sp0000000001",
    ]);
    expect(spy).toHaveBeenCalledWith(1, ["sp0000000001"]);
    expect(result).toEqual([4]);
  });

  it("returns an empty list without querying", async () => {
    const spy = vi.fn(async () => []);
    expect(await service({ findSpacesByPublicIds: spy }).resolveSpaces(1, [])).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });

  it("rejects with 404 when any public id is unknown or belongs to another org", async () => {
    await expect(
      service({ findSpacesByPublicIds: async () => [a] }).resolveSpaces(1, [
        "sp0000000001",
        "sp-other-org",
      ]),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });
  });
});

describe("createSpaceDirectory", () => {
  it("binds the db-backed tenancy lookup", () => {
    const directory = createSpaceDirectory({} as Db);
    expect(typeof directory.resolve).toBe("function");
  });
});
