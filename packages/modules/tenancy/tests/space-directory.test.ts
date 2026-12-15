import { describe, expect, it, vi } from "vitest";
import type { Db } from "@corekg/framework";
import type { TenancyRepository } from "../src/application/ports.js";
import { TenancyService } from "../src/application/tenancy-service.js";
import type { Namespace } from "../src/domain/tenancy.js";
import { createSpaceDirectory } from "../src/space-directory.js";

const namespace = (id: number, publicId: string): Namespace => ({
  id,
  publicId,
  orgId: 1,
  name: publicId,
  description: "",
  status: "active",
  createdAt: new Date(0),
});
const a = namespace(4, "nsp0000000001");
const b = namespace(5, "nsp0000000002");

const service = (repo: Partial<TenancyRepository>): TenancyService =>
  new TenancyService(repo as unknown as TenancyRepository);

describe("TenancyService.resolveNamespaces", () => {
  it("returns internal ids in input order regardless of row order", async () => {
    const result = await service({
      findNamespacesByPublicIds: async () => [b, a],
    }).resolveNamespaces(1, ["nsp0000000001", "nsp0000000002"]);
    expect(result).toEqual([4, 5]);
  });

  it("looks up each public id once", async () => {
    const spy = vi.fn(async () => [a]);
    const result = await service({ findNamespacesByPublicIds: spy }).resolveNamespaces(1, [
      "nsp0000000001",
      "nsp0000000001",
    ]);
    expect(spy).toHaveBeenCalledWith(1, ["nsp0000000001"]);
    expect(result).toEqual([4]);
  });

  it("returns an empty list without querying", async () => {
    const spy = vi.fn(async () => []);
    expect(await service({ findNamespacesByPublicIds: spy }).resolveNamespaces(1, [])).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });

  it("rejects with 404 when any public id is unknown or belongs to another org", async () => {
    await expect(
      service({ findNamespacesByPublicIds: async () => [a] }).resolveNamespaces(1, [
        "nsp0000000001",
        "nsp-other-org",
      ]),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });
  });
});

describe("createSpaceDirectory", () => {
  it("binds the db-backed namespace lookup", () => {
    const directory = createSpaceDirectory({} as Db);
    expect(typeof directory.resolve).toBe("function");
  });
});
