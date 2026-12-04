import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb, destroyDb, runMigrations, type Db } from "@corekg/framework";

const url = process.env.TEST_DATABASE_URL;
const schema = `models_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

const pid = (): string => randomBytes(6).toString("hex");

describe.skipIf(!url)("model gateway schema", () => {
  let db: Db;
  let orgId: number;
  let providerId: number;

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);

    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));

    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${pid()}, 'Acme') returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    const provider = await sql<{ id: string }>`
      insert into model_providers (public_id, org_id, type, name, base_url, secret_ref)
      values (${pid()}, ${orgId}, 'openai_compatible', 'main', 'https://models.test', 'MODEL_KEY')
      returning id
    `.execute(db);
    providerId = Number(provider.rows[0]!.id);
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  beforeEach(async () => {
    await sql`truncate model_profiles cascade`.execute(db);
    await sql`truncate model_usage`.execute(db);
    await sql`truncate model_quotas`.execute(db);
  });

  async function addProfile(input: {
    scene?: string;
    dimensions?: number | null;
    isPrimary?: boolean;
    version?: number;
    fallbackProfileId?: number | null;
  }): Promise<number> {
    const result = await sql<{ id: string }>`
      insert into model_profiles (
        public_id, org_id, provider_id, scene, model, dimensions, version, is_primary,
        fallback_profile_id
      ) values (
        ${pid()}, ${orgId}, ${providerId}, ${input.scene ?? "qa"}, 'gpt-test',
        ${input.dimensions ?? null}, ${input.version ?? 1}, ${input.isPrimary ?? false},
        ${input.fallbackProfileId ?? null}
      ) returning id
    `.execute(db);
    return Number(result.rows[0]!.id);
  }

  it("allows only one primary active profile per org and scene", async () => {
    await addProfile({ isPrimary: true });

    await expect(addProfile({ isPrimary: true, version: 2 })).rejects.toThrow();
  });

  it("allows a fallback profile in the same scene", async () => {
    const primary = await addProfile({ isPrimary: true });
    await expect(
      addProfile({ version: 2, fallbackProfileId: primary }),
    ).resolves.toEqual(expect.any(Number));

    const linked = await sql<{ fallback_profile_id: string }>`
      select fallback_profile_id from model_profiles where fallback_profile_id = ${primary}
    `.execute(db);
    expect(linked.rows[0]!.fallback_profile_id).toBe(String(primary));
  });

  it("rejects an embedding profile without dimensions", async () => {
    await expect(addProfile({ scene: "embedding", dimensions: null })).rejects.toThrow();
    await expect(addProfile({ scene: "embedding", dimensions: 1024 })).resolves.toEqual(
      expect.any(Number),
    );
  });

  it("upserts monthly usage on the org/profile/period key", async () => {
    const profileId = await addProfile({});
    const insert = async () =>
      sql`
        insert into model_usage (org_id, profile_id, period_start, calls, tokens_in, tokens_out, cost)
        values (${orgId}, ${profileId}, '2026-12-01', 1, 10, 5, 0.1)
        on conflict (org_id, profile_id, period_start) do update set
          calls = model_usage.calls + 1,
          tokens_in = model_usage.tokens_in + excluded.tokens_in,
          tokens_out = model_usage.tokens_out + excluded.tokens_out,
          cost = model_usage.cost + excluded.cost,
          updated_at = now()
      `.execute(db);

    await insert();
    await insert();

    const usage = await sql<{ calls: string; tokens_in: string; cost: string }>`
      select calls, tokens_in, cost from model_usage
      where org_id = ${orgId} and profile_id = ${profileId}
    `.execute(db);
    expect(usage.rows).toHaveLength(1);
    expect(usage.rows[0]!.calls).toBe("2");
    expect(usage.rows[0]!.tokens_in).toBe("20");
  });

  it("keeps one quota row per org and scene", async () => {
    await sql`
      insert into model_quotas (org_id, scene) values (${orgId}, 'qa')
    `.execute(db);
    await expect(
      sql`insert into model_quotas (org_id, scene) values (${orgId}, 'qa')`.execute(db),
    ).rejects.toThrow();
  });
});
