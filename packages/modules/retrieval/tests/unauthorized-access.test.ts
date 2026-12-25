import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, createId, destroyDb, runMigrations, type Db } from "@corekg/framework";
import {
  createChunkAclResolver,
  createPermissionService,
  createRetrievalAcl,
} from "@corekg/permission";
import { PostgresPassageSearch } from "@corekg/passage";
import { RetrievalService } from "../src/application/retrieval-service.js";
import { PostgresQaSearch } from "../src/infrastructure/postgres-qa-search.js";
import type { RetrievalItem } from "../src/domain/retrieval.js";

const passages = (items: RetrievalItem[]): Extract<RetrievalItem, { kind: "passage" }>[] =>
  items.filter((item): item is Extract<RetrievalItem, { kind: "passage" }> => item.kind === "passage");

const url = process.env.TEST_DATABASE_URL;
const schema = `retrieval_acl_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");
const VECTOR = JSON.stringify(
  Array.from({ length: 1024 }, (_, index) => (index === 0 ? 1 : 0)),
);
const ALT_VECTOR = JSON.stringify(
  Array.from({ length: 1024 }, (_, index) => (index === 1 ? 1 : 0)),
);

describe.skipIf(!url)("unauthorized retrieval regression", () => {
  let db: Db;
  let orgId: number;
  let otherOrgId: number;
  let spaceId: number;
  let companySpaceId: number;
  let unreachableSpaceId: number;
  let otherSpaceId: number;
  let profileId: number;
  let parentDeptId: number;
  let childDeptId: number;
  let otherDeptId: number;
  let viewer: number;
  let otherViewer: number;
  let deptMember: number;
  let companyMember: number;
  let outsider: number;
  let foreignUser: number;

  interface SeedInput {
    org?: number;
    namespaceId: number;
    label: string;
    content: string;
    contentKind?: "text" | "excel";
    ac?: Array<{
      subjectType: "user" | "department" | "company";
      subjectId: number;
      effect: "allow" | "deny";
    }>;
    visibility?: "space" | "restricted";
    aclRead?: number[];
    aclDeptRead?: number[];
    aclOrg?: boolean;
    aclTruncated?: boolean;
    vector?: string;
  }

  async function createNamespace(org: number, name: string, scope: "custom" | "company" = "custom") {
    const namespace = await sql<{ id: string }>`
      insert into namespaces (public_id, org_id, name, public_scope)
      values (${createId()}, ${org}, ${name}, ${scope}) returning id
    `.execute(db);
    return Number(namespace.rows[0]!.id);
  }

  async function createUser(): Promise<number> {
    const user = await sql<{ id: string }>`
      insert into users (public_id, email)
      values (${createId()}, ${`${createId()}@example.com`}) returning id
    `.execute(db);
    return Number(user.rows[0]!.id);
  }

  async function createDepartment(org: number, name: string, parentId?: number) {
    const department = await sql<{ id: string }>`
      insert into departments (public_id, org_id, parent_id, name)
      values (${createId()}, ${org}, ${parentId ?? null}, ${name}) returning id
    `.execute(db);
    return Number(department.rows[0]!.id);
  }

  async function createEmployee(org: number, userId: number, departmentId: number) {
    const uin = await sql<{ id: string }>`
      insert into user_identifications (public_id, user_id, org_id, subject_type, issuer, name)
      values (${createId()}, ${userId}, ${org}, 'company', 'corekg', 'member') returning id
    `.execute(db);
    const employee = await sql<{ id: string }>`
      insert into employees (public_id, org_id, user_id, uin_id)
      values (${createId()}, ${org}, ${userId}, ${Number(uin.rows[0]!.id)}) returning id
    `.execute(db);
    await sql`
      insert into employee_departments (employee_id, department_id, is_primary)
      values (${Number(employee.rows[0]!.id)}, ${departmentId}, true)
    `.execute(db);
  }

  async function bindRole(org: number, namespaceId: number, userId: number, roleName: string) {
    const role = await sql<{ id: string }>`
      select id from roles where org_id = ${org} and name = ${roleName}
    `.execute(db);
    await sql`
      insert into role_bindings (public_id, org_id, namespace_id, subject_type, subject_id, role_id)
      values (${createId()}, ${org}, ${namespaceId}, 'user', ${userId}, ${Number(role.rows[0]!.id)})
    `.execute(db);
  }

  async function seedDocument(input: SeedInput) {
    const org = input.org ?? orgId;
    const document = await sql<{ id: string; public_id: string }>`
      insert into documents (public_id, org_id, namespace_id, title, mime_type)
      values (${createId()}, ${org}, ${input.namespaceId}, ${input.label}, 'text/plain')
      returning id, public_id
    `.execute(db);
    const documentId = Number(document.rows[0]!.id);
    const version = await sql<{ id: string }>`
      insert into document_versions (
        public_id, org_id, namespace_id, document_id, version_no, content_hash,
        storage_uri, mime_type, content_kind, parse_status, index_status, status
      ) values (
        ${createId()}, ${org}, ${input.namespaceId}, ${documentId}, 1, ${createId()},
        'file:///tmp/source', 'text/plain', ${input.contentKind ?? "text"},
        'parsed', 'indexed', 'active'
      ) returning id
    `.execute(db);
    const versionId = Number(version.rows[0]!.id);
    await sql`
      update documents set current_version_id = ${versionId} where id = ${documentId}
    `.execute(db);

    for (const acl of input.ac ?? []) {
      await sql`
        insert into resource_acl
          (public_id, org_id, namespace_id, resource_type, resource_id, subject_type, subject_id, action, effect)
        values
          (${createId()}, ${org}, ${input.namespaceId}, 'document', ${documentId},
           ${acl.subjectType}, ${acl.subjectId}, 'read', ${acl.effect})
      `.execute(db);
    }
    const computed =
      input.ac === undefined
        ? {
            visibility: input.visibility ?? "space",
            aclRead: input.aclRead ?? [],
            aclDeptRead: input.aclDeptRead ?? [],
            aclOrg: input.aclOrg ?? false,
            aclTruncated: input.aclTruncated ?? false,
          }
        : await createChunkAclResolver(db).resolve({
            orgId: org,
            namespaceId: input.namespaceId,
            documentId,
          });

    const passage = await sql<{ id: string }>`
      insert into passages (
        public_id, org_id, namespace_id, document_id, document_version_id,
        section_no, content, content_type, status
      ) values (
        ${createId()}, ${org}, ${input.namespaceId}, ${documentId}, ${versionId},
        1, ${input.content}, 'text', 'active'
      ) returning id
    `.execute(db);
    const chunk = await sql<{ id: string }>`
      insert into chunks (
        public_id, org_id, namespace_id, document_id, document_version_id, passage_id,
        profile_id, sequence, content, visibility, acl_read, acl_dept_read, acl_org,
        acl_truncated, status
      ) values (
        ${createId()}, ${org}, ${input.namespaceId}, ${documentId}, ${versionId},
        ${Number(passage.rows[0]!.id)}, ${profileId}, 0, ${input.content},
        ${computed.visibility}, ${computed.aclRead}::bigint[], ${computed.aclDeptRead}::bigint[],
        ${computed.aclOrg}, ${computed.aclTruncated}, 'embedded'
      ) returning id
    `.execute(db);
    await sql`
      insert into chunk_vectors (chunk_id, profile_id, embedding)
      values (${Number(chunk.rows[0]!.id)}, ${profileId}, ${input.vector ?? VECTOR}::vector)
    `.execute(db);
    return { documentId, documentPublicId: document.rows[0]!.public_id };
  }

  function service(vector: number[] | null = null): RetrievalService {
    const permission = createPermissionService(db);
    return new RetrievalService({
      search: new PostgresPassageSearch(db),
      qa: new PostgresQaSearch(db),
      acl: createRetrievalAcl(permission),
      embedder: {
        embed: async () => (vector === null ? null : { profileId, vector }),
      },
      reranker: {
        rerank: async ({ documents }) => documents.map((_, index) => ({ index, score: 1 - index / 100 })),
      },
      evidence: { byPassages: async () => new Map() },
    });
  }

  let deniedDocId: number;
  let excelDocId: number;
  let deptDeniedDocId: number;
  let deptRestrictedDocId: number;
  let companyDocId: number;

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);
    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema},public`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));

    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Acme') returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    const otherOrg = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Other') returning id
    `.execute(db);
    otherOrgId = Number(otherOrg.rows[0]!.id);

    spaceId = await createNamespace(orgId, "Team");
    companySpaceId = await createNamespace(orgId, "Company", "company");
    unreachableSpaceId = await createNamespace(orgId, "Private");
    otherSpaceId = await createNamespace(otherOrgId, "Other team");

    const permission = createPermissionService(db);
    await permission.seed();

    parentDeptId = await createDepartment(orgId, "Engineering");
    childDeptId = await createDepartment(orgId, "Platform", parentDeptId);
    otherDeptId = await createDepartment(orgId, "Sales");
    viewer = await createUser();
    otherViewer = await createUser();
    deptMember = await createUser();
    companyMember = await createUser();
    outsider = await createUser();
    foreignUser = await createUser();
    await createEmployee(orgId, deptMember, childDeptId);
    await createEmployee(orgId, otherViewer, otherDeptId);
    await bindRole(orgId, spaceId, viewer, "viewer");
    await bindRole(orgId, spaceId, otherViewer, "viewer");
    await bindRole(orgId, spaceId, deptMember, "viewer");
    await bindRole(otherOrgId, otherSpaceId, foreignUser, "viewer");

    const provider = await sql<{ id: string }>`
      insert into model_providers (public_id, org_id, name, base_url)
      values (${createId()}, ${orgId}, 'Local', 'http://127.0.0.1:8000') returning id
    `.execute(db);
    const profile = await sql<{ id: string }>`
      insert into model_profiles (public_id, org_id, provider_id, scene, model, dimensions)
      values (${createId()}, ${orgId}, ${Number(provider.rows[0]!.id)}, 'embedding', 'bge-m3', 1024)
      returning id
    `.execute(db);
    profileId = Number(profile.rows[0]!.id);

    await seedDocument({ namespaceId: spaceId, label: "alpha visible", content: "alpha visible policy" });
    deniedDocId = (
      await seedDocument({
        namespaceId: spaceId,
        label: "alpha deniedledger",
        content: "alpha deniedledger secret",
        ac: [{ subjectType: "user", subjectId: viewer, effect: "deny" }],
      })
    ).documentId;
    excelDocId = (
      await seedDocument({
        namespaceId: spaceId,
        label: "alpha exceltable",
        content: "alpha exceltable rows",
        contentKind: "excel",
        ac: [{ subjectType: "user", subjectId: viewer, effect: "deny" }],
      })
    ).documentId;
    deptDeniedDocId = (
      await seedDocument({
        namespaceId: spaceId,
        label: "alpha deptsecret",
        content: "alpha deptsecret budget",
        ac: [{ subjectType: "department", subjectId: parentDeptId, effect: "deny" }],
      })
    ).documentId;
    deptRestrictedDocId = (
      await seedDocument({
        namespaceId: spaceId,
        label: "alpha deptallow",
        content: "alpha deptallow plan",
        visibility: "restricted",
        aclDeptRead: [parentDeptId],
      })
    ).documentId;
    await seedDocument({
      namespaceId: spaceId,
      label: "alpha companysecret",
      content: "alpha companysecret salary",
      ac: [{ subjectType: "company", subjectId: orgId, effect: "deny" }],
    });
    companyDocId = (
      await seedDocument({
        namespaceId: companySpaceId,
        label: "alpha companypolicy",
        content: "alpha companypolicy handbook",
      })
    ).documentId;
    await seedDocument({
      org: otherOrgId,
      namespaceId: otherSpaceId,
      label: "alpha otherorgsecret",
      content: "alpha otherorgsecret foreign",
    });

    await sql`
      insert into qa_pairs (public_id, org_id, namespace_id, question, answer, status)
      values
        (${createId()}, ${orgId}, ${spaceId}, 'How do I reset access?', 'reset via main link', 'active'),
        (${createId()}, ${orgId}, ${unreachableSpaceId}, 'How do I reset access?', 'hidden reset answer', 'active'),
        (${createId()}, ${otherOrgId}, ${otherSpaceId}, 'How do I reset access?', 'foreign reset answer', 'active')
    `.execute(db);
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  const query = (input: {
    orgId?: number;
    namespaceIds: number[];
    query: string;
    userId: number;
  }) =>
    service().query({
      orgId: input.orgId ?? orgId,
      namespaceIds: input.namespaceIds,
      query: input.query,
      aclSubject: { type: "user", id: input.userId },
      includeEvidence: false,
    });

  it("denies cross-org and unreachable spaces before retrieval", async () => {
    const noRole = await query({ namespaceIds: [spaceId], query: "alpha visible", userId: outsider });
    expect(noRole.items).toEqual([]);
    expect(noRole.degraded).toContain("skipped_spaces");

    const crossOrg = await query({
      namespaceIds: [spaceId, otherSpaceId],
      query: "alpha",
      userId: viewer,
    });
    expect(crossOrg.degraded).toContain("skipped_spaces");
    expect(crossOrg.items.map((item) => item.namespaceId)).toEqual(
      crossOrg.items.map(() => spaceId),
    );
    expect(crossOrg.items.some((item) => item.content.includes("otherorgsecret"))).toBe(false);

    const foreign = await query({
      orgId: otherOrgId,
      namespaceIds: [spaceId],
      query: "alpha visible",
      userId: foreignUser,
    });
    expect(foreign.items).toEqual([]);
  });

  it("excludes denied documents for their target but keeps them for other viewers", async () => {
    expect(await query({ namespaceIds: [spaceId], query: "deniedledger", userId: viewer })).toMatchObject({
      items: [],
    });
    const allowed = await query({
      namespaceIds: [spaceId],
      query: "deniedledger",
      userId: otherViewer,
    });
    expect(passages(allowed.items).map((item) => item.documentId)).toContain(deniedDocId);

    expect(await query({ namespaceIds: [spaceId], query: "exceltable", userId: viewer })).toMatchObject({
      items: [],
    });
    const excel = await query({ namespaceIds: [spaceId], query: "exceltable", userId: otherViewer });
    expect(passages(excel.items).map((item) => item.documentId)).toContain(excelDocId);
  });

  it("applies parent department denies and department-only chunk ACLs", async () => {
    expect(await query({ namespaceIds: [spaceId], query: "deptsecret", userId: deptMember })).toMatchObject({
      items: [],
    });
    const sibling = await query({
      namespaceIds: [spaceId],
      query: "deptsecret",
      userId: otherViewer,
    });
    expect(passages(sibling.items).map((item) => item.documentId)).toContain(deptDeniedDocId);

    const inherited = await query({
      namespaceIds: [spaceId],
      query: "deptallow",
      userId: deptMember,
    });
    expect(passages(inherited.items).map((item) => item.documentId)).toContain(deptRestrictedDocId);
    expect(await query({ namespaceIds: [spaceId], query: "deptallow", userId: otherViewer })).toMatchObject({
      items: [],
    });
  });

  it("lets org members read company spaces and enforces company denies", async () => {
    const company = await query({
      namespaceIds: [companySpaceId],
      query: "companypolicy",
      userId: companyMember,
    });
    expect(passages(company.items).map((item) => item.documentId)).toContain(companyDocId);

    const foreign = await query({
      orgId: otherOrgId,
      namespaceIds: [companySpaceId],
      query: "companypolicy",
      userId: foreignUser,
    });
    expect(foreign.items).toEqual([]);
    expect(foreign.degraded).toContain("skipped_spaces");

    expect(
      await query({ namespaceIds: [spaceId], query: "companysecret", userId: viewer }),
    ).toMatchObject({ items: [] });
    expect(
      await query({ namespaceIds: [spaceId], query: "companysecret", userId: otherViewer }),
    ).toMatchObject({ items: [] });
  });

  it("restricts QA retrieval to allowed namespaces", async () => {
    const result = await query({
      namespaceIds: [spaceId, unreachableSpaceId, otherSpaceId],
      query: "reset",
      userId: viewer,
    });
    const qa = result.items.filter((item) => item.kind === "qa");
    expect(qa.map((item) => item.content)).toEqual(["reset via main link"]);
    expect(qa[0]!.namespaceId).toBe(spaceId);

    const outsiderResult = await query({
      namespaceIds: [spaceId],
      query: "reset",
      userId: outsider,
    });
    expect(outsiderResult.items).toEqual([]);
  });

  it("applies document deny to vector hits as well as keyword hits", async () => {
    const allowed = await seedDocument({
      namespaceId: spaceId,
      label: "alpha vectorprobe allowed",
      content: "alpha vectorprobe allowed",
      vector: ALT_VECTOR,
    });
    const denied = await seedDocument({
      namespaceId: spaceId,
      label: "alpha vectorprobe denied",
      content: "alpha vectorprobe denied",
      vector: ALT_VECTOR,
      ac: [{ subjectType: "user", subjectId: viewer, effect: "deny" }],
    });
    const result = await service(JSON.parse(ALT_VECTOR) as number[]).query({
      orgId,
      namespaceIds: [spaceId],
      query: "vectorprobe",
      aclSubject: { type: "user", id: viewer },
      includeEvidence: false,
    });
    const ids = passages(result.items).map((item) => item.documentId);
    expect(ids).toContain(allowed.documentId);
    expect(ids).not.toContain(denied.documentId);
  });
});


