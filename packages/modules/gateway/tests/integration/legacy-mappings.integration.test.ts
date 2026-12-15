import { sql } from "kysely";
import { beforeAll, expect, it } from "vitest";
import { createLegacyMappingRepository } from "../../src/infrastructure/postgres-legacy.repository.js";
import { describeDb, useTestDb } from "../support/db.js";

const ORG = 200;
const OTHER_ORG = 201;

describeDb("postgres legacy id mappings", () => {
  const db = useTestDb();
  let repository: ReturnType<typeof createLegacyMappingRepository>;

  beforeAll(async () => {
    await sql`insert into organizations (id, public_id, name) values
      (${ORG}, 'org000000200', 'org'),
      (${OTHER_ORG}, 'org000000201', 'other')`.execute(db());
    repository = createLegacyMappingRepository(db());
  });

  it("maps a legacy forest id to a namespace id both ways and keeps tenants apart", async () => {
    await repository.saveLegacyId("forest", "20001", 5, ORG);
    await repository.saveLegacyId("forest", "20001", 9, OTHER_ORG);

    expect(await repository.findLegacyId("forest", "20001", ORG)).toBe(5);
    expect(await repository.findLegacyId("forest", "20001", OTHER_ORG)).toBe(9);
    expect(await repository.findLegacyId("forest", "20001")).toBe(5);
    expect(await repository.findLegacyIdOf("forest", ORG, 5)).toBe("20001");
    expect(await repository.findLegacyId("forest", "99999", ORG)).toBeUndefined();
  });

  it("overwrites the target for the same legacy id", async () => {
    await repository.saveLegacyId("forest", "30001", 700, ORG);
    await repository.saveLegacyId("forest", "30001", 701, ORG);

    expect(await repository.findLegacyId("forest", "30001", ORG)).toBe(701);
  });
});
