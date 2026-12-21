import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, destroyDb, runMigrations, type Db } from "@corekg/framework";
import { LexiconService } from "../src/application/lexicon-service.js";
import { PostgresLexiconRepository } from "../src/infrastructure/postgres-lexicon.repository.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `lexicon_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const pid = (): string => randomBytes(6).toString("hex");

describe.skipIf(!url)("lexicon repository", () => {
  let db: Db;
  let service: LexiconService;
  let orgId: number;
  let otherOrgId: number;
  let namespaceId: number;
  let otherNamespaceId: number;

  beforeAll(async () => {
    const root = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(root);
    await destroyDb(root);

    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));

    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${pid()}, 'Acme') returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    const other = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${pid()}, 'Other') returning id
    `.execute(db);
    otherOrgId = Number(other.rows[0]!.id);
    const namespaces = await sql<{ id: string; org_id: string }>`
      insert into namespaces (public_id, org_id, name)
      values
        (${pid()}, ${orgId}, 'Main'),
        (${pid()}, ${otherOrgId}, 'Other')
      returning id, org_id
    `.execute(db);
    namespaceId = Number(namespaces.rows.find((row) => Number(row.org_id) === orgId)!.id);
    otherNamespaceId = Number(
      namespaces.rows.find((row) => Number(row.org_id) === otherOrgId)!.id,
    );
    service = new LexiconService(new PostgresLexiconRepository(db));
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const root = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(root);
    await destroyDb(root);
  });

  it("stores synonym groups with children and expands queries", async () => {
    const group = await service.create({
      orgId,
      namespaceId,
      kind: "synonym",
      createdBy: 1,
      word: "知识库",
      childWords: ["语料库", "文档库"],
    });
    expect(group.children.map((child) => child.word)).toEqual(["语料库", "文档库"]);

    const listed = await service.list({
      orgId,
      namespaceId,
      kind: "synonym",
      limit: 10,
      offset: 0,
    });
    expect(listed.map((item) => item.word)).toEqual(["知识库"]);
    expect(await service.count(orgId, namespaceId, "synonym")).toBe(1);

    expect(await service.expand({ orgId, namespaceId, query: "文档库怎么用" })).toBe(
      "知识库怎么用",
    );
  });

  it("rejects duplicates and keeps orgs apart", async () => {
    await expect(
      service.create({ orgId, namespaceId, kind: "synonym", createdBy: 1, word: "知识库" }),
    ).rejects.toMatchObject({ status: 409 });

    const other = await service.list({
      orgId: otherOrgId,
      namespaceId: otherNamespaceId,
      kind: "synonym",
      limit: 10,
      offset: 0,
    });
    expect(other).toEqual([]);
  });

  it("replaces children on update and hides removed groups", async () => {
    const group = await service.create({
      orgId,
      namespaceId,
      kind: "synonym",
      createdBy: 1,
      word: "汽车",
      childWords: ["轿车"],
    });
    const updated = await service.update({
      orgId,
      namespaceId,
      kind: "synonym",
      publicId: group.publicId,
      word: "汽车",
      childWords: ["轿车", "车辆"],
    });
    expect(updated.children.map((child) => child.word)).toEqual(["车辆", "轿车"]);
    expect(await service.expand({ orgId, namespaceId, query: "车辆" })).toBe("汽车");

    await service.remove(orgId, namespaceId, "synonym", group.publicId);
    expect(await service.count(orgId, namespaceId, "synonym")).toBe(1);
    expect(await service.expand({ orgId, namespaceId, query: "车辆" })).toBe("车辆");
  });

  it("bulk creates synonym groups in one call", async () => {
    const before = await service.count(orgId, namespaceId, "synonym");
    const created = await service.bulkCreate({
      orgId,
      namespaceId,
      kind: "synonym",
      createdBy: 1,
      items: [
        { word: "批量税", childWords: ["bulk tax"] },
        { word: "批量费", childWords: ["bulk fee"] },
      ],
    });
    expect(created).toBe(2);
    expect(await service.count(orgId, namespaceId, "synonym")).toBe(before + 2);
  });

  it("rolls back the whole bulk batch when an item conflicts", async () => {
    await service.create({
      orgId,
      namespaceId,
      kind: "synonym",
      createdBy: 1,
      word: "批量已有",
    });
    const before = await service.count(orgId, namespaceId, "synonym");
    await expect(
      service.bulkCreate({
        orgId,
        namespaceId,
        kind: "synonym",
        createdBy: 1,
        items: [{ word: "批量新词" }, { word: "批量已有" }],
      }),
    ).rejects.toMatchObject({ status: 409, message: "lexicon_word_exists" });
    expect(await service.count(orgId, namespaceId, "synonym")).toBe(before);
    expect(
      await service.count(orgId, namespaceId, "synonym", "批量新词"),
    ).toBe(0);
  });

  it("keeps industry terms with descriptions and expands them", async () => {
    const term = await service.create({
      orgId,
      namespaceId,
      kind: "major",
      createdBy: 1,
      word: "RAG",
      description: "检索增强生成",
    });
    expect(term.description).toBe("检索增强生成");
    expect(await service.expand({ orgId, namespaceId, query: "RAG 是什么" })).toBe(
      "RAG(检索增强生成) 是什么",
    );
    await expect(
      service.create({ orgId, namespaceId, kind: "major", createdBy: 1, word: "LLM" }),
    ).rejects.toMatchObject({ status: 400 });
  });
});
