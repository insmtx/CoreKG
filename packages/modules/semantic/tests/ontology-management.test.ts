import { randomBytes } from "node:crypto";
import { sql } from "kysely";
import { expect, it } from "vitest";
import { AppError, createServer, PostgresOutboxWriter, withTransaction, type Db } from "@corekg/framework";
import { OntologyManagementService } from "../src/application/ontology-management-service.js";
import { EovBindingService } from "../src/application/eov-binding-service.js";
import { EntityService } from "../src/application/entity-service.js";
import { FactService } from "../src/application/fact-service.js";
import { RelationService } from "../src/application/relation-service.js";
import { OntologyService } from "../src/application/ontology-service.js";
import { OntologyResolver } from "../src/application/ontology-resolver.js";
import type { GraphTransactions } from "../src/application/graph-ports.js";
import { PostgresOntologyManagementTransactions } from "../src/infrastructure/postgres-ontology-management.repository.js";
import { PostgresEntityRepository, PostgresEntityTransactions } from "../src/infrastructure/postgres-entity.repository.js";
import { PostgresEovBindingRepository } from "../src/infrastructure/postgres-eov-binding.repository.js";
import { PostgresFactRepository } from "../src/infrastructure/postgres-fact.repository.js";
import { PostgresGraphQueryRepository } from "../src/infrastructure/postgres-graph-query.repository.js";
import { PostgresGraphRepository } from "../src/infrastructure/postgres-graph.repository.js";
import { PostgresKnowledgeTransactions } from "../src/infrastructure/postgres-knowledge.transactions.js";
import { PostgresOntologyRepository } from "../src/infrastructure/postgres-ontology.repository.js";
import { PostgresOntologyResolutionStore } from "../src/infrastructure/postgres-ontology-resolver.js";
import { PostgresRelationRepository, PostgresRelationTransactions } from "../src/infrastructure/postgres-relation.repository.js";
import { createGraphPublicationWriter } from "../src/infrastructure/graph-publication.writer.js";
import { registerOntologyRoutes } from "../src/interfaces/ontology.routes.js";
import { createBoundGraph, createNamespace, createNamespaceInOrg, createOrg, type NamespaceFixture } from "./support/fixtures.js";
import { fakeAuthority } from "./support/acl.js";
import { describeDb, useTestDb } from "./support/db.js";

const suffix = () => randomBytes(6).toString("hex");
const INDUSTRY_FAMILY_PUBLIC_ID = "fam900000001";
const INDUSTRY_VERSION_PUBLIC_ID = "ont900000001";

function management(db: Db): OntologyManagementService {
  return new OntologyManagementService(new PostgresOntologyManagementTransactions(db));
}

/** Customer draft family inheriting the seeded industry ontology. */
async function customerDraft(
  db: Db,
  f: NamespaceFixture,
  name = `finance ext ${suffix()}`,
): Promise<{ publicId: string; familyId: number }> {
  const version = await management(db).create(f.orgId, f.userId, {
    name,
    parentFamilyPublicId: INDUSTRY_FAMILY_PUBLIC_ID,
  });
  return { publicId: version.publicId, familyId: version.familyId };
}

function writeServices(db: Db) {
  const ontology = new OntologyService(
    new PostgresOntologyRepository(db),
    new OntologyResolver(new PostgresOntologyResolutionStore(db)),
    new PostgresGraphRepository(db),
  );
  const entityRepository = new PostgresEntityRepository(db);
  const authority = fakeAuthority();
  const entities = new EntityService(entityRepository, ontology, authority, new PostgresEntityTransactions(db));
  const relations = new RelationService(
    new PostgresRelationRepository(db), entityRepository, ontology, authority,
    new PostgresRelationTransactions(db, new PostgresOutboxWriter()),
  );
  const facts = new FactService(
    new PostgresFactRepository(db), entityRepository, ontology, authority,
    new PostgresKnowledgeTransactions(db, new PostgresOutboxWriter()),
    new PostgresGraphQueryRepository(db),
  );
  return { entities, relations, facts };
}

function graphTransactions(db: Db): GraphTransactions {
  const outbox = new PostgresOutboxWriter();
  return {
    run: (fn) =>
      withTransaction(db, (trx) =>
        fn({
          graphs: new PostgresGraphRepository(trx),
          ontologies: new PostgresOntologyRepository(trx),
          entities: new PostgresEntityRepository(trx),
          relations: new PostgresRelationRepository(trx),
          binding: new PostgresEovBindingRepository(trx, outbox),
        }),
      ),
  };
}

/** Adds the standard customer class + rule set used by write-gate tests. */
async function seedCustomerDefinitions(db: Db, f: NamespaceFixture, publicId: string): Promise<void> {
  const svc = management(db);
  await svc.createClass(f.orgId, publicId, {
    name: "Customer",
    properties: [
      { name: "name", type: "string", required: true },
      { name: "age", type: "number", required: false },
    ],
  });
  await svc.createRule(f.orgId, publicId, "error", {
    schema_version: 1, kind: "property_range", class_key: "customer", property_key: "age", min: 0, max: 150,
  });
  await svc.createRule(f.orgId, publicId, "error", {
    schema_version: 1, kind: "relation_cardinality", relation_key: "issues", max: 1,
  });
  await svc.createRule(f.orgId, publicId, "error", {
    schema_version: 1, kind: "fact_validity_non_overlap", class_key: "bank_account",
  });
}

describeDb("ontology management (lifecycle, rules, impact)", () => {
  const getDb = useTestDb();

  it("creates a customer draft; list scoping and layer restrictions hold", async () => {
    const db = getDb();
    const f = await createNamespace(db);
    const otherOrg = await createOrg(db);
    const svc = management(db);
    const draft = await svc.create(f.orgId, f.userId, {
      name: `mine ${suffix()}`,
      parentFamilyPublicId: INDUSTRY_FAMILY_PUBLIC_ID,
    });
    expect(draft).toMatchObject({ layer: "customer", status: "draft", version: 1, orgId: f.orgId });

    const visible = await svc.list(f.orgId, { includeArchived: false });
    expect(visible.map((v) => v.publicId)).toContain(draft.publicId);
    expect(visible.some((v) => v.layer === "platform")).toBe(true);
    expect(visible.some((v) => v.publicId === INDUSTRY_VERSION_PUBLIC_ID)).toBe(true);
    // Legacy graph-local rows (status active, no family) never appear.
    expect(visible.every((v) => v.status !== "active")).toBe(true);

    const foreign = await svc.list(otherOrg, { includeArchived: false });
    expect(foreign.map((v) => v.publicId)).not.toContain(draft.publicId);
    await expect(svc.get(otherOrg, draft.publicId)).rejects.toMatchObject({ code: "not_found", status: 404 });

    await expect(svc.create(f.orgId, f.userId, { name: `x ${suffix()}`, layer: "industry" }))
      .rejects.toMatchObject({ code: "permission_denied", status: 403 });
    await expect(svc.create(f.orgId, f.userId, { name: `x ${suffix()}`, parentFamilyPublicId: "missing" }))
      .rejects.toMatchObject({ code: "not_found", status: 404 });

    // include_archived and parent_family_id filters over a real version chain.
    await svc.publish(f.orgId, draft.publicId);
    const draft2 = await svc.clone(f.orgId, f.userId, draft.publicId);
    await svc.publish(f.orgId, draft2.publicId);
    const withoutArchived = await svc.list(f.orgId, { includeArchived: false });
    expect(withoutArchived.map((v) => v.publicId)).not.toContain(draft.publicId);
    const withArchived = await svc.list(f.orgId, { includeArchived: true });
    expect(withArchived.map((v) => v.publicId)).toContain(draft.publicId);
    const byParent = await svc.list(f.orgId, { includeArchived: true, parentFamilyPublicId: INDUSTRY_FAMILY_PUBLIC_ID });
    expect(byParent.map((v) => v.publicId)).toContain(draft2.publicId);
    expect(byParent.every((v) => v.parentFamilyPublicId === INDUSTRY_FAMILY_PUBLIC_ID)).toBe(true);
  });

  it("detail merges inherited seed items; child CRUD keeps logical keys", async () => {
    const db = getDb();
    const f = await createNamespace(db);
    const svc = management(db);
    const { publicId } = await customerDraft(db, f);
    const cls = await svc.createClass(f.orgId, publicId, {
      name: "Customer",
      properties: [{ name: "name", type: "string", required: true }],
    });
    const relation = await svc.createRelation(f.orgId, publicId, {
      name: "HOLDS", subjectClassKey: "customer", objectClassKey: "bank_account",
    });
    const rule = await svc.createRule(f.orgId, publicId, "error", {
      schema_version: 1, kind: "property_comparison", class_key: "customer", property_key: "name", op: "ne", value: "",
    });

    const detail = await svc.get(f.orgId, publicId);
    const bank = detail.classes.find((c) => c.key === "bank")!;
    expect(bank.inherited).toBe(true);
    expect(bank.source.ontologyVersionId).not.toBe(detail.version.id);
    expect(detail.sourceLabels.get(bank.source.ontologyVersionId)?.ontologyPublicId).toBe(INDUSTRY_VERSION_PUBLIC_ID);
    const issues = detail.relations.find((r) => r.key === "issues")!;
    expect(issues.inherited).toBe(true);
    expect(issues.subjectClassKey).toBe("bank");
    const local = detail.classes.find((c) => c.key === "customer")!;
    expect(local.inherited).toBe(false);
    expect(local.id).toBe(cls.id);
    expect(detail.relations.find((r) => r.key === "holds")!.id).toBe(relation.id);
    expect(detail.rules.find((r) => r.id === rule.id)!.inherited).toBe(false);

    // Rename keeps the logical key; relation endpoints may reference inherited classes.
    const renamed = await svc.updateClass(f.orgId, publicId, cls.id, { name: "Client" });
    expect(renamed.key).toBe("customer");
    expect(renamed.name).toBe("Client");
    const renamedRelation = await svc.updateRelation(f.orgId, publicId, relation.id, { name: "OWNS" });
    expect(renamedRelation.key).toBe("holds");

    // Version rename is metadata only.
    const patched = await svc.patch(f.orgId, publicId, { name: `renamed ${suffix()}`, description: "d" });
    expect(patched.description).toBe("d");
    const after = await svc.get(f.orgId, publicId);
    expect(after.classes.find((c) => c.key === "customer")!.key).toBe("customer");
  });

  it("rejects invalid rules at save time and aggregates them in validate", async () => {
    const db = getDb();
    const f = await createNamespace(db);
    const svc = management(db);
    const { publicId } = await customerDraft(db, f);
    await svc.createClass(f.orgId, publicId, {
      name: "Customer",
      properties: [{ name: "name", type: "string", required: true }],
    });

    await expect(svc.createRule(f.orgId, publicId, "error", {
      schema_version: 1, kind: "property_comparison", class_key: "ghost", property_key: "name", op: "eq", value: 1,
    })).rejects.toMatchObject({ code: "ontology_rule_invalid", status: 422 });
    await expect(svc.createRule(f.orgId, publicId, "error", {
      schema_version: 1, kind: "property_regex", class_key: "customer", property_key: "name", pattern: "(",
    })).rejects.toMatchObject({ code: "ontology_rule_invalid", status: 422 });
    await expect(svc.createRule(f.orgId, publicId, "error", {
      schema_version: 1, kind: "property_range", class_key: "customer", property_key: "name", min: 0,
    })).rejects.toMatchObject({ code: "ontology_rule_invalid", status: 422 });

    // A dangling rule stored out-of-band fails the merge closed (422), so
    // validate/publish refuse it instead of silently ignoring the reference.
    const versionId = (await svc.get(f.orgId, publicId)).version.id;
    const dangling = await sql<{ id: string }>`
      insert into ontology_rules (ontology_id, severity, expr_json)
      values (${versionId}, 'error', ${JSON.stringify({
        schema_version: 1, kind: "property_comparison", class_key: "ghost", property_key: "x", op: "eq", value: 1,
      })}::jsonb)
      returning id
    `.execute(db);
    await expect(svc.validate(f.orgId, publicId))
      .rejects.toMatchObject({ code: "ontology_conflict", status: 422 });
    await sql`delete from ontology_rules where id = ${Number(dangling.rows[0]!.id)}`.execute(db);

    // Advisory rules aggregate as warnings without blocking validation.
    await sql`
      insert into ontology_rules (ontology_id, severity, expr_json)
      values (${versionId}, 'warning', ${JSON.stringify({
        schema_version: 1, kind: "property_comparison", class_key: "customer", property_key: "name", op: "ne", value: "",
      })}::jsonb)
    `.execute(db);
    const report = await svc.validate(f.orgId, publicId);
    expect(report.valid).toBe(true);
    expect(report.errors).toHaveLength(0);
    expect(report.warnings.length).toBeGreaterThan(0);
    expect(report.impact).not.toBeNull();
  });

  it("publish preserves child ids; clone is idempotent and copies keyed children", async () => {
    const db = getDb();
    const f = await createNamespace(db);
    const svc = management(db);
    const { publicId } = await customerDraft(db, f);
    const cls = await svc.createClass(f.orgId, publicId, {
      name: "Customer",
      properties: [{ name: "name", type: "string", required: true }],
    });
    const rule = await svc.createRule(f.orgId, publicId, "error", {
      schema_version: 1, kind: "property_comparison", class_key: "customer", property_key: "name", op: "ne", value: "",
    });

    const published = await svc.publish(f.orgId, publicId);
    expect(published.status).toBe("published");
    expect(published.publishedAt).not.toBeNull();
    // publishedAt comes from the actual published row, not a client-side clock.
    const storedAt = await sql<{ published_at: Date }>`select published_at from ontologies where public_id = ${publicId}`.execute(db);
    expect(published.publishedAt!.getTime()).toBe(storedAt.rows[0]!.published_at.getTime());
    const afterPublish = await svc.get(f.orgId, publicId);
    expect(afterPublish.classes.find((c) => c.key === "customer")!.id).toBe(cls.id);
    expect(afterPublish.rules.find((r) => r.id === rule.id)).toBeDefined();
    expect(afterPublish.family.name).toBe(published.name);

    // Non-draft mutations are rejected.
    await expect(svc.patch(f.orgId, publicId, { name: "nope" }))
      .rejects.toMatchObject({ code: "ontology_not_draft", status: 409 });
    await expect(svc.createClass(f.orgId, publicId, { name: "Late" }))
      .rejects.toMatchObject({ code: "ontology_not_draft", status: 409 });
    await expect(svc.remove(f.orgId, publicId)).rejects.toMatchObject({ status: 409 });

    const draft2 = await svc.clone(f.orgId, f.userId, publicId);
    expect(draft2.status).toBe("draft");
    expect(draft2.version).toBe(2);
    const again = await svc.clone(f.orgId, f.userId, publicId);
    expect(again.publicId).toBe(draft2.publicId);
    const copied = await svc.get(f.orgId, draft2.publicId);
    const copiedClass = copied.classes.find((c) => c.key === "customer")!;
    expect(copiedClass.inherited).toBe(false);
    expect(copiedClass.id).not.toBe(cls.id);
    expect(copied.rules.some((r) => r.rule.kind === "property_comparison" && !r.inherited)).toBe(true);

    // Publishing v2 archives v1 without touching its published_at.
    const v1Before = await sql<{ published_at: Date }>`select published_at from ontologies where public_id = ${publicId}`.execute(db);
    const published2 = await svc.publish(f.orgId, draft2.publicId);
    expect(published2.version).toBe(2);
    const chain = (await svc.get(f.orgId, draft2.publicId)).versionChain;
    expect(chain.find((e) => e.publicId === publicId)!.status).toBe("archived");
    const v1After = await sql<{ published_at: Date }>`select published_at from ontologies where public_id = ${publicId}`.execute(db);
    expect(v1After.rows[0]!.published_at.getTime()).toBe(v1Before.rows[0]!.published_at.getTime());

    // Platform/industry ontologies are read-only.
    await expect(svc.clone(f.orgId, f.userId, INDUSTRY_VERSION_PUBLIC_ID))
      .rejects.toMatchObject({ code: "permission_denied", status: 403 });
  });

  it("delete restrictions: draft-only, family in use, child families", async () => {
    const db = getDb();
    const f = await createNamespace(db);
    const svc = management(db);

    // Last draft of a fresh family deletes the family too.
    const solo = await customerDraft(db, f, `solo ${suffix()}`);
    await svc.remove(f.orgId, solo.publicId);
    const families = await sql<{ count: number }>`select count(*)::int as count from ontology_families where id = ${solo.familyId}`.execute(db);
    expect(Number(families.rows[0]!.count)).toBe(0);

    // A draft alongside a published version cannot be deleted (family in use).
    const { publicId } = await customerDraft(db, f);
    await svc.publish(f.orgId, publicId);
    const draft = await svc.clone(f.orgId, f.userId, publicId);
    await expect(svc.remove(f.orgId, draft.publicId))
      .rejects.toMatchObject({ code: "ontology_family_in_use", status: 409 });
    // Published versions are never deletable through the management API.
    await expect(svc.remove(f.orgId, publicId))
      .rejects.toMatchObject({ code: "ontology_not_draft", status: 409 });

    // A family with child families cannot be deleted either.
    const parent = await customerDraft(db, f, `parent ${suffix()}`);
    const parentDetail = await svc.get(f.orgId, parent.publicId);
    await svc.create(f.orgId, f.userId, {
      name: `child ${suffix()}`,
      parentFamilyPublicId: parentDetail.family.publicId,
    });
    await expect(svc.remove(f.orgId, parent.publicId))
      .rejects.toMatchObject({ code: "ontology_family_in_use", status: 409 });
  });

  it("inherited items are read-only except tightening overrides", async () => {
    const db = getDb();
    const f = await createNamespace(db);
    const svc = management(db);
    // Base family publishes Customer; child-family drafts inherit it (clone
    // drafts copy their own children, so inheritance comes from ancestors).
    const base = await customerDraft(db, f, `tighten base ${suffix()}`);
    await svc.createClass(f.orgId, base.publicId, {
      name: "Customer",
      properties: [{ name: "tier", type: "string", required: true, enumValues: ["a", "b", "c"] }],
    });
    await svc.publish(f.orgId, base.publicId);
    const baseFamily = (await svc.get(f.orgId, base.publicId)).family;
    const child = await svc.create(f.orgId, f.userId, {
      name: `tighten child ${suffix()}`,
      parentFamilyPublicId: baseFamily.publicId,
    });
    const detail = await svc.get(f.orgId, child.publicId);
    const inherited = detail.classes.find((c) => c.key === "customer")!;
    expect(inherited.inherited).toBe(true);

    // Tightening materializes a local override with the same key.
    const tightened = await svc.updateClass(f.orgId, child.publicId, inherited.id, {
      properties: [{ name: "tier", type: "string", required: true, enumValues: ["a", "b"] }],
    });
    expect(tightened.key).toBe("customer");
    const after = await svc.get(f.orgId, child.publicId);
    const override = after.classes.find((c) => c.key === "customer")!;
    expect(override.inherited).toBe(false);
    expect(override.properties.find((p) => p.key === "tier")!.required).toBe(true);
    expect(override.properties.find((p) => p.key === "tier")!.enumValues).toEqual(["a", "b"]);

    // Relaxing, widening, renaming or deleting inherited items is rejected.
    const child2 = await svc.create(f.orgId, f.userId, {
      name: `tighten child2 ${suffix()}`,
      parentFamilyPublicId: baseFamily.publicId,
    });
    const inherited2 = (await svc.get(f.orgId, child2.publicId)).classes.find((c) => c.key === "customer")!;
    await expect(svc.updateClass(f.orgId, child2.publicId, inherited2.id, {
      properties: [{ name: "tier", type: "string", required: false, enumValues: ["a", "b", "c"] }],
    })).rejects.toMatchObject({ code: "ontology_conflict", status: 422 });
    await expect(svc.updateClass(f.orgId, child2.publicId, inherited2.id, {
      properties: [{ name: "tier", type: "string", required: true, enumValues: ["a", "b", "c", "d"] }],
    })).rejects.toMatchObject({ code: "ontology_conflict", status: 422 });
    await expect(svc.updateClass(f.orgId, child2.publicId, inherited2.id, { name: "Renamed" }))
      .rejects.toMatchObject({ code: "ontology_inherited_read_only", status: 409 });
    await expect(svc.deleteClass(f.orgId, child2.publicId, inherited2.id))
      .rejects.toMatchObject({ code: "ontology_inherited_read_only", status: 409 });
    const inheritedRelation = (await svc.get(f.orgId, child2.publicId)).relations.find((r) => r.key === "issues")!;
    await expect(svc.deleteRelation(f.orgId, child2.publicId, inheritedRelation.id))
      .rejects.toMatchObject({ code: "ontology_inherited_read_only", status: 409 });
  });

  it("rejects self-parent and family cycles", async () => {
    const db = getDb();
    const f = await createNamespace(db);
    const svc = management(db);
    // b publishes first; a inherits b; then b's next draft re-parents onto a,
    // closing a cycle that only the draft-substituted impact chain can see.
    const b = await svc.create(f.orgId, f.userId, { name: `cycle b ${suffix()}` });
    await svc.publish(f.orgId, b.publicId);
    const bFamily = (await svc.get(f.orgId, b.publicId)).family;
    const a = await svc.create(f.orgId, f.userId, {
      name: `cycle a ${suffix()}`,
      parentFamilyPublicId: bFamily.publicId,
    });
    await svc.publish(f.orgId, a.publicId);
    const aFamily = (await svc.get(f.orgId, a.publicId)).family;
    await createBoundGraph(db, { orgId: f.orgId, parentFamilyId: b.familyId });

    const b2 = await svc.clone(f.orgId, f.userId, b.publicId);
    await expect(svc.patch(f.orgId, b2.publicId, { parentFamilyPublicId: bFamily.publicId }))
      .rejects.toMatchObject({ code: "ontology_conflict", status: 422 });
    // The cycle-creating re-parent is rejected at PATCH itself (not just impact).
    await expect(svc.patch(f.orgId, b2.publicId, { parentFamilyPublicId: aFamily.publicId }))
      .rejects.toMatchObject({ code: "ontology_conflict", status: 422 });
    // Resolution stays fail-closed: a cycle forced out-of-band still blocks impact.
    await sql`update ontologies set parent_family_id = ${aFamily.id} where public_id = ${b2.publicId}`.execute(db);
    await expect(svc.impact(f.orgId, b2.publicId))
      .rejects.toMatchObject({ code: "ontology_conflict", status: 422 });
  });

  it("publish impact reaches graphs bound to descendant families", async () => {
    const db = getDb();
    const f = await createNamespace(db);
    const svc = management(db);
    const parent = await customerDraft(db, f, `impact parent ${suffix()}`);
    await svc.createClass(f.orgId, parent.publicId, {
      name: "Legacy",
      properties: [{ name: "name", type: "string", required: false }],
    });
    await svc.publish(f.orgId, parent.publicId);
    const parentFamily = (await svc.get(f.orgId, parent.publicId)).family;
    const child = await svc.create(f.orgId, f.userId, {
      name: `impact child ${suffix()}`,
      parentFamilyPublicId: parentFamily.publicId,
    });
    await svc.publish(f.orgId, child.publicId);
    const graph = await createBoundGraph(db, { orgId: f.orgId, parentFamilyId: child.familyId });
    const { entities } = writeServices(db);
    const legacy = await entities.create({
      orgId: f.orgId, namespaceId: graph.namespaceId, class: "Legacy", name: "Old",
      properties: {}, createdBy: f.userId, status: "published",
    });

    const draft = await svc.clone(f.orgId, f.userId, parent.publicId);
    const detail = await svc.get(f.orgId, draft.publicId);
    await svc.updateClass(f.orgId, draft.publicId, detail.classes.find((c) => c.key === "legacy")!.id, { deprecated: true });
    const impact = await svc.impact(f.orgId, draft.publicId);
    expect(impact.blocked).toBe(true);
    expect(impact.blockers.some((b) => b.kind === "deprecated_class_in_use" && b.sample.includes(legacy.publicId))).toBe(true);
  });

  it("publish blocks on deprecated class in use and rule violations; impact reports them", async () => {
    const db = getDb();
    const f = await createNamespace(db);
    const svc = management(db);
    const { publicId, familyId } = await customerDraft(db, f);
    await svc.createClass(f.orgId, publicId, {
      name: "Legacy",
      properties: [{ name: "name", type: "string", required: false }],
    });
    await svc.createClass(f.orgId, publicId, {
      name: "Customer",
      properties: [{ name: "age", type: "number", required: false }],
    });
    await svc.publish(f.orgId, publicId);
    const graph = await createBoundGraph(db, { orgId: f.orgId, parentFamilyId: familyId });
    const { entities } = writeServices(db);
    const legacy = await entities.create({
      orgId: f.orgId, namespaceId: graph.namespaceId, class: "Legacy", name: "Old",
      properties: {}, createdBy: f.userId, status: "published",
    });
    const aged = await entities.create({
      orgId: f.orgId, namespaceId: graph.namespaceId, class: "Customer", name: "Aged",
      properties: { age: 200 }, createdBy: f.userId, status: "published",
    });

    const draft = await svc.clone(f.orgId, f.userId, publicId);
    const draftDetail = await svc.get(f.orgId, draft.publicId);
    await svc.updateClass(f.orgId, draft.publicId, draftDetail.classes.find((c) => c.key === "legacy")!.id, { deprecated: true });
    await svc.createRule(f.orgId, draft.publicId, "error", {
      schema_version: 1, kind: "property_range", class_key: "customer", property_key: "age", max: 150,
    });

    const impact = await svc.impact(f.orgId, draft.publicId);
    expect(impact.blocked).toBe(true);
    const deprecated = impact.blockers.find((b) => b.kind === "deprecated_class_in_use");
    expect(deprecated).toMatchObject({ key: "legacy", count: 1, sample: [legacy.publicId] });
    const ruleViolation = impact.blockers.find((b) => b.kind === "rule_violation");
    expect(ruleViolation).toMatchObject({ rule_kind: "property_range", object_type: "entity", count: 1, sample: [aged.publicId] });

    await expect(svc.publish(f.orgId, draft.publicId)).rejects.toMatchObject({
      code: "ontology_breaking_change", status: 409,
    });
    const report = await svc.validate(f.orgId, draft.publicId);
    expect(report.valid).toBe(true);
    expect(report.impact!.blocked).toBe(true);

    // Retiring the offending entities unblocks the publish.
    await sql`update entities set status = 'deprecated' where id in (${legacy.id}, ${aged.id})`.execute(db);
    const published = await svc.publish(f.orgId, draft.publicId);
    expect(published.status).toBe("published");
  });

  it("upgrade preview and accept surface rule_violation and deprecated_class_in_use blockers", async () => {
    const db = getDb();
    const f = await createNamespace(db);
    const svc = management(db);
    const { publicId, familyId } = await customerDraft(db, f);
    await svc.createClass(f.orgId, publicId, {
      name: "Legacy",
      properties: [{ name: "name", type: "string", required: false }],
    });
    await svc.publish(f.orgId, publicId);
    const graph = await createBoundGraph(db, { orgId: f.orgId, parentFamilyId: familyId });
    const { entities } = writeServices(db);
    const legacy = await entities.create({
      orgId: f.orgId, namespaceId: graph.namespaceId, class: "Legacy", name: "Old",
      properties: { name: "Old" }, createdBy: f.userId, status: "published",
    });

    // Clone + mark deprecated, then publish out-of-band (fixture-style) so the
    // binding preview sees a breaking candidate the management gate would stop.
    const draft = await svc.clone(f.orgId, f.userId, publicId);
    const detail = await svc.get(f.orgId, draft.publicId);
    await svc.updateClass(f.orgId, draft.publicId, detail.classes.find((c) => c.key === "legacy")!.id, { deprecated: true });
    await svc.createRule(f.orgId, draft.publicId, "error", {
      schema_version: 1, kind: "property_comparison", class_key: "legacy", property_key: "name", op: "eq", value: "never",
    });
    await sql`update ontologies set status = 'archived' where public_id = ${publicId}`.execute(db);
    await sql`update ontologies set status = 'published', published_at = now() where public_id = ${draft.publicId}`.execute(db);

    const binding = new EovBindingService(graphTransactions(db));
    const preview = await binding.previewUpgrade(graph.graphId);
    expect(preview.upgradeAvailable).toBe(true);
    expect(preview.blocked).toBe(true);
    expect(preview.blockers.some((b) => b.kind === "deprecated_class_in_use" && b.sample.includes(legacy.publicId))).toBe(true);
    expect(preview.blockers.some((b) => b.kind === "rule_violation" && b.object_type === "entity")).toBe(true);
    await expect(binding.acceptUpgrade({ graphId: graph.graphId, actorId: f.userId }))
      .rejects.toMatchObject({ code: "ontology_upgrade_blocked", status: 409 });
  });

  it("rule violations block entity/relation/fact writes with 422 details; structural codes unchanged", async () => {
    const db = getDb();
    const f = await createNamespace(db);
    const svc = management(db);
    const { publicId, familyId } = await customerDraft(db, f);
    await seedCustomerDefinitions(db, f, publicId);
    await svc.publish(f.orgId, publicId);
    const graph = await createBoundGraph(db, { orgId: f.orgId, parentFamilyId: familyId });
    const { entities, relations, facts } = writeServices(db);
    const ns = graph.namespaceId;

    // Entity range rule on create and update.
    await expect(entities.create({
      orgId: f.orgId, namespaceId: ns, class: "Customer", name: "Too Old",
      properties: { name: "Too Old", age: 200 }, createdBy: f.userId, status: "published",
    })).rejects.toMatchObject({ code: "ontology_rule_violation", status: 422 });
    const customer = await entities.create({
      orgId: f.orgId, namespaceId: ns, class: "Customer", name: "Fine",
      properties: { name: "Fine", age: 30 }, createdBy: f.userId, status: "published",
    });
    try {
      await entities.update({ orgId: f.orgId, namespaceId: ns, publicId: customer.publicId, properties: { name: "Fine", age: 200 } });
      expect.unreachable("update should violate the range rule");
    } catch (error) {
      const app = error as AppError;
      expect(app.code).toBe("ontology_rule_violation");
      expect(app.status).toBe(422);
      const violations = app.details?.["violations"] as Array<Record<string, unknown>>;
      expect(violations[0]).toMatchObject({ rule_kind: "property_range", field: "age" });
      expect(violations[0]!["object"]).toMatchObject({ type: "entity", public_id: customer.publicId });
    }
    // Structural failure keeps the legacy 400 mapping.
    await expect(entities.create({
      orgId: f.orgId, namespaceId: ns, class: "Customer", name: "No Name",
      properties: {}, createdBy: f.userId, status: "published",
    })).rejects.toMatchObject({ code: "invalid_argument", status: 400 });

    // Relation cardinality: one ISSUES edge per bank subject.
    const bank = await entities.create({
      orgId: f.orgId, namespaceId: ns, class: "Bank", name: "Acme",
      properties: { name: "Acme" }, createdBy: f.userId, status: "published",
    });
    const account = async (name: string, number: string) => entities.create({
      orgId: f.orgId, namespaceId: ns, class: "BankAccount", name,
      properties: { name, number }, createdBy: f.userId, status: "published",
    });
    const acc1 = await account("Account One", "1");
    const acc2 = await account("Account Two", "2");
    const edge = await relations.create({
      orgId: f.orgId, namespaceId: ns, subjectId: bank.id, objectId: acc1.id,
      relationType: "ISSUES", createdBy: f.userId, status: "published",
    });
    await expect(relations.create({
      orgId: f.orgId, namespaceId: ns, subjectId: bank.id, objectId: acc2.id,
      relationType: "ISSUES", createdBy: f.userId, status: "published",
    })).rejects.toMatchObject({ code: "ontology_rule_violation", status: 422 });
    // Updating the existing edge excludes itself from the count.
    await expect(relations.update({
      orgId: f.orgId, namespaceId: ns, publicId: edge.publicId, validTo: new Date("2030-01-01T00:00:00Z"),
    })).resolves.toBeDefined();

    // Fact non-overlap on the bank_account class, half-open intervals.
    const from = new Date("2020-01-01T00:00:00Z");
    const to = new Date("2021-01-01T00:00:00Z");
    const fact = await facts.create({
      orgId: f.orgId, namespaceId: ns, subjectId: acc1.id, predicate: "number",
      value: { type: "string", value: "A" }, validFrom: from, validTo: to, createdBy: f.userId,
    });
    await expect(facts.create({
      orgId: f.orgId, namespaceId: ns, subjectId: acc1.id, predicate: "number",
      value: { type: "string", value: "B" },
      validFrom: new Date("2020-06-01T00:00:00Z"), validTo: new Date("2021-06-01T00:00:00Z"), createdBy: f.userId,
    })).rejects.toMatchObject({ code: "ontology_rule_violation", status: 422 });
    // Adjacent interval [2021, 2022) does not overlap [2020, 2021).
    await expect(facts.create({
      orgId: f.orgId, namespaceId: ns, subjectId: acc1.id, predicate: "number",
      value: { type: "string", value: "C" }, validFrom: to, validTo: new Date("2022-01-01T00:00:00Z"), createdBy: f.userId,
    })).resolves.toBeDefined();
    // Extending the first fact over the second is blocked (self excluded).
    await expect(facts.update({
      orgId: f.orgId, namespaceId: ns, publicId: fact.publicId, version: fact.version,
      validTo: new Date("2022-06-01T00:00:00Z"), updatedBy: f.userId,
    })).rejects.toMatchObject({ code: "ontology_rule_violation", status: 422 });
    // Structural fact codes are unchanged.
    await expect(facts.create({
      orgId: f.orgId, namespaceId: ns, subjectId: acc1.id, predicate: "number",
      value: { type: "number", value: 5 }, validFrom: from, validTo: to, createdBy: f.userId,
    })).rejects.toMatchObject({ code: "type_mismatch", status: 422 });
    await expect(facts.create({
      orgId: f.orgId, namespaceId: ns, subjectId: acc1.id, predicate: "ghost",
      value: { type: "string", value: "x" }, validFrom: from, validTo: to, createdBy: f.userId,
    })).rejects.toMatchObject({ code: "unknown_predicate", status: 422 });
  });

  it("two customer families reuse the seed industry without copying; EOV stores v2 rules", async () => {
    const db = getDb();
    const f = await createNamespace(db);
    const svc = management(db);
    const a = await customerDraft(db, f, `reuse a ${suffix()}`);
    const b = await customerDraft(db, f, `reuse b ${suffix()}`);
    await svc.createClass(f.orgId, a.publicId, { name: "Branch", properties: [] });
    await svc.createClass(f.orgId, b.publicId, { name: "Vault", properties: [] });
    await svc.createRule(f.orgId, a.publicId, "warning", {
      schema_version: 1, kind: "property_comparison", class_key: "bank", property_key: "name", op: "ne", value: "",
    });
    await svc.publish(f.orgId, a.publicId);
    await svc.publish(f.orgId, b.publicId);

    const viewA = await svc.get(f.orgId, a.publicId);
    const viewB = await svc.get(f.orgId, b.publicId);
    for (const view of [viewA, viewB]) {
      expect(view.classes.filter((c) => !c.inherited).map((c) => c.key)).toHaveLength(1);
      expect(view.classes.find((c) => c.key === "bank")!.inherited).toBe(true);
      expect(view.relations.find((r) => r.key === "manages")!.inherited).toBe(true);
    }
    expect(viewA.rules).toHaveLength(1);
    expect(viewB.rules).toHaveLength(0);

    const graph = await createBoundGraph(db, { orgId: f.orgId, parentFamilyId: a.familyId });
    const aVersionId = (await svc.get(f.orgId, a.publicId)).version.id;
    const eov = await sql<{ resolved_view: { schemaVersion: number; rules: Array<{ source: { ontologyVersionId: number }; inherited: boolean }> } }>`
      select resolved_view from ontology_effective_versions where id = ${graph.eovId}
    `.execute(db);
    expect(eov.rows[0]!.resolved_view.schemaVersion).toBe(2);
    expect(eov.rows[0]!.resolved_view.rules).toHaveLength(1);
    // Inherited is relative to the graph-local layer; the rule comes from family a.
    expect(eov.rows[0]!.resolved_view.rules[0]!.source.ontologyVersionId).toBe(aVersionId);
  });

  it("HTTP routes: org scoping, lifecycle and child CRUD over real PG", async () => {
    const db = getDb();
    const f = await createNamespace(db);
    const otherOrg = await createOrg(db);
    const svc = management(db);
    let caller = { orgId: f.orgId, userId: f.userId, uinId: 0, employeeId: 0, kind: "user" as const };
    const config = { service: "ontology-test", host: "127.0.0.1", port: 0, env: "test" as const, logLevel: "silent" as const };
    const app = createServer(config);
    registerOntologyRoutes(app, {
      ontologies: svc,
      authenticator: { authenticate: async () => undefined, principalOf: () => caller },
    });

    const created = await app.inject({
      method: "POST", url: "/v3/ontologies",
      payload: { name: `http ${suffix()}`, parent_family_id: INDUSTRY_FAMILY_PUBLIC_ID },
    });
    expect(created.statusCode).toBe(200);
    const detail = created.json();
    expect(detail.status).toBe("draft");
    expect(detail.family.public_id).toBeTruthy();
    expect(detail.classes.find((c: { key: string }) => c.key === "bank").inherited).toBe(true);
    const publicId = detail.public_id as string;

    const listed = await app.inject({ method: "GET", url: "/v3/ontologies?layer=customer" });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().items.every((v: { layer: string }) => v.layer === "customer")).toBe(true);
    const badLayer = await app.inject({ method: "GET", url: "/v3/ontologies?layer=bogus" });
    expect(badLayer.statusCode).toBe(400);

    const classCreated = await app.inject({
      method: "POST", url: `/v3/ontologies/${publicId}/classes`,
      payload: { name: "Customer", properties: [{ name: "name", type: "string", required: true }] },
    });
    expect(classCreated.statusCode).toBe(200);
    const classId = classCreated.json().id as number;
    expect(Number.isInteger(classId)).toBe(true);
    const classPatched = await app.inject({
      method: "PATCH", url: `/v3/ontologies/${publicId}/classes/${classId}`,
      payload: { name: "Client" },
    });
    expect(classPatched.statusCode).toBe(200);
    expect(classPatched.json().key).toBe("customer");
    const badChildId = await app.inject({ method: "PATCH", url: `/v3/ontologies/${publicId}/classes/abc`, payload: {} });
    expect(badChildId.statusCode).toBe(400);

    const ruleCreated = await app.inject({
      method: "POST", url: `/v3/ontologies/${publicId}/rules`,
      payload: { rule: { schema_version: 1, kind: "property_comparison", class_key: "customer", property_key: "name", op: "ne", value: "" } },
    });
    expect(ruleCreated.statusCode).toBe(200);
    const ruleId = ruleCreated.json().id as number;
    const rulePatched = await app.inject({
      method: "PATCH", url: `/v3/ontologies/${publicId}/rules/${ruleId}`,
      payload: { severity: "warning" },
    });
    expect(rulePatched.statusCode).toBe(200);
    expect(rulePatched.json().severity).toBe("warning");
    const ruleDeleted = await app.inject({ method: "DELETE", url: `/v3/ontologies/${publicId}/rules/${ruleId}` });
    expect(ruleDeleted.statusCode).toBe(200);

    const validated = await app.inject({ method: "POST", url: `/v3/ontologies/${publicId}/validate` });
    expect(validated.statusCode).toBe(200);
    expect(validated.json().valid).toBe(true);
    const impacted = await app.inject({ method: "GET", url: `/v3/ontologies/${publicId}/impact` });
    expect(impacted.statusCode).toBe(200);
    expect(impacted.json().blocked).toBe(false);

    const published = await app.inject({ method: "POST", url: `/v3/ontologies/${publicId}/publish` });
    expect(published.statusCode).toBe(200);
    expect(published.json().status).toBe("published");
    const nonDraft = await app.inject({ method: "PATCH", url: `/v3/ontologies/${publicId}`, payload: { name: "x" } });
    expect(nonDraft.statusCode).toBe(409);
    expect(nonDraft.json().code).toBe("ontology_not_draft");

    const cloned = await app.inject({ method: "POST", url: `/v3/ontologies/${publicId}/drafts` });
    expect(cloned.statusCode).toBe(200);
    expect(cloned.json().version).toBe(2);
    const draftPublicId = cloned.json().public_id as string;
    const deleted = await app.inject({ method: "DELETE", url: `/v3/ontologies/${draftPublicId}` });
    // Family still has the published v1, so the draft delete is refused.
    expect(deleted.statusCode).toBe(409);

    // Cross-org reads are 404; platform writes are 403.
    caller = { ...caller, orgId: otherOrg };
    const foreign = await app.inject({ method: "GET", url: `/v3/ontologies/${publicId}` });
    expect(foreign.statusCode).toBe(404);
    const platformWrite = await app.inject({ method: "POST", url: `/v3/ontologies/${INDUSTRY_VERSION_PUBLIC_ID}/drafts` });
    expect(platformWrite.statusCode).toBe(403);
    await app.close();
  });

  it("inherited class PATCH rejects description/isIdentifier and never materializes a no-op override", async () => {
    const db = getDb();
    const f = await createNamespace(db);
    const svc = management(db);
    const base = await customerDraft(db, f, `readonly base ${suffix()}`);
    await svc.createClass(f.orgId, base.publicId, {
      name: "Customer",
      properties: [
        { name: "tier", type: "string", required: false, enumValues: ["a", "b", "c"] },
        { name: "code", type: "string", required: false, isIdentifier: true },
      ],
    });
    await svc.publish(f.orgId, base.publicId);
    const baseFamily = (await svc.get(f.orgId, base.publicId)).family;
    const child = await svc.create(f.orgId, f.userId, {
      name: `readonly child ${suffix()}`,
      parentFamilyPublicId: baseFamily.publicId,
    });
    const inherited = (await svc.get(f.orgId, child.publicId)).classes.find((c) => c.key === "customer")!;
    expect(inherited.inherited).toBe(true);

    await expect(svc.updateClass(f.orgId, child.publicId, inherited.id, { description: "x" }))
      .rejects.toMatchObject({ code: "ontology_inherited_read_only", status: 409 });
    // isIdentifier is read-only in either direction.
    await expect(svc.updateClass(f.orgId, child.publicId, inherited.id, {
      properties: [{ name: "code", type: "string", required: false, isIdentifier: false }],
    })).rejects.toMatchObject({ code: "ontology_inherited_read_only", status: 409 });
    await expect(svc.updateClass(f.orgId, child.publicId, inherited.id, {
      properties: [{ name: "tier", type: "string", required: false, enumValues: ["a", "b", "c"], isIdentifier: true }],
    })).rejects.toMatchObject({ code: "ontology_inherited_read_only", status: 409 });

    // Identical properties (or none) are a no-op: rejected, and no override row.
    await expect(svc.updateClass(f.orgId, child.publicId, inherited.id, {
      properties: [
        { name: "tier", type: "string", required: false, enumValues: ["a", "b", "c"] },
        { name: "code", type: "string", required: false, isIdentifier: true },
      ],
    })).rejects.toMatchObject({ code: "ontology_inherited_read_only", status: 409 });
    await expect(svc.updateClass(f.orgId, child.publicId, inherited.id, {}))
      .rejects.toMatchObject({ code: "ontology_inherited_read_only", status: 409 });
    const after = await svc.get(f.orgId, child.publicId);
    expect(after.classes.find((c) => c.key === "customer")!.inherited).toBe(true);
    const localRows = await sql<{ count: number }>`
      select count(*)::int as count from ontology_classes where ontology_id = ${after.version.id}
    `.execute(db);
    expect(Number(localRows.rows[0]!.count)).toBe(0);

    // A real tightening (required false->true) still materializes the override.
    const tightened = await svc.updateClass(f.orgId, child.publicId, inherited.id, {
      properties: [{ name: "tier", type: "string", required: true, enumValues: ["a", "b", "c"] }],
    });
    expect(tightened.key).toBe("customer");
    expect((await svc.get(f.orgId, child.publicId)).classes.find((c) => c.key === "customer")!.inherited).toBe(false);
  });

  it("cardinality min is completeness-only: write gate allows edges, impact enumerates zero-edge subjects", async () => {
    const db = getDb();
    const f = await createNamespace(db);
    const svc = management(db);
    const { publicId, familyId } = await customerDraft(db, f);
    await svc.createClass(f.orgId, publicId, {
      name: "Branch", parentKey: "bank", properties: [{ name: "name", type: "string", required: true }],
    });
    await svc.createRule(f.orgId, publicId, "error", {
      schema_version: 1, kind: "relation_cardinality", relation_key: "issues", min: 1, max: 1, subject_class_key: "bank",
    });
    await svc.publish(f.orgId, publicId);
    const graph = await createBoundGraph(db, { orgId: f.orgId, parentFamilyId: familyId });
    const { entities, relations } = writeServices(db);
    const ns = graph.namespaceId;
    const bank = await entities.create({ orgId: f.orgId, namespaceId: ns, class: "Bank", name: "Acme", properties: { name: "Acme" }, createdBy: f.userId, status: "published" });
    const branch = await entities.create({ orgId: f.orgId, namespaceId: ns, class: "Branch", name: "Sub", properties: { name: "Sub" }, createdBy: f.userId, status: "published" });
    const acc1 = await entities.create({ orgId: f.orgId, namespaceId: ns, class: "BankAccount", name: "One", properties: { name: "One", number: "1" }, createdBy: f.userId, status: "published" });
    const acc2 = await entities.create({ orgId: f.orgId, namespaceId: ns, class: "BankAccount", name: "Two", properties: { name: "Two", number: "2" }, createdBy: f.userId, status: "published" });

    // Both bank and descendant branch subjects have zero edges: min blocks impact
    // and samples the subject entities (not edges).
    const draft = await svc.clone(f.orgId, f.userId, publicId);
    let impact = await svc.impact(f.orgId, draft.publicId);
    const minBlocker = impact.blockers.find((b) => b.kind === "rule_violation" && b.rule_kind === "relation_cardinality");
    expect(minBlocker).toMatchObject({ object_type: "entity", count: 2 });
    expect(minBlocker!.sample).toEqual(expect.arrayContaining([bank.publicId, branch.publicId]));

    // The write gate allows the first edge toward min, for bank and descendant branch.
    const edge1 = await relations.create({ orgId: f.orgId, namespaceId: ns, subjectId: bank.id, objectId: acc1.id, relationType: "ISSUES", createdBy: f.userId, status: "published" });
    await expect(relations.create({ orgId: f.orgId, namespaceId: ns, subjectId: branch.id, objectId: acc1.id, relationType: "ISSUES", createdBy: f.userId, status: "published" })).resolves.toBeDefined();
    impact = await svc.impact(f.orgId, draft.publicId);
    expect(impact.blockers.some((b) => b.kind === "rule_violation" && b.rule_kind === "relation_cardinality")).toBe(false);

    // max still gates writes: a second bank edge is rejected.
    await expect(relations.create({ orgId: f.orgId, namespaceId: ns, subjectId: bank.id, objectId: acc2.id, relationType: "ISSUES", createdBy: f.userId, status: "published" }))
      .rejects.toMatchObject({ code: "ontology_rule_violation", status: 422 });

    // An existing max violation seeded out-of-band is reported by impact (edge samples).
    const edge2PublicId = `rel-${suffix()}`;
    await sql`
      insert into relations (public_id, org_id, namespace_id, subject_id, relation_type_id, relation_key, object_id, properties, valid_from, visibility, created_by, status)
      values (${edge2PublicId}, ${f.orgId}, ${ns}, ${bank.id}, ${edge1.relationTypeId}, 'issues', ${acc2.id}, '{}'::jsonb, now(), 'space', ${f.userId}, 'published')
    `.execute(db);
    impact = await svc.impact(f.orgId, draft.publicId);
    const maxBlocker = impact.blockers.find((b) => b.kind === "rule_violation" && b.rule_kind === "relation_cardinality" && b.object_type === "relation");
    expect(maxBlocker).toBeDefined();
    expect(maxBlocker!.sample).toEqual(expect.arrayContaining([edge1.publicId, edge2PublicId]));
    await expect(svc.publish(f.orgId, draft.publicId)).rejects.toMatchObject({ code: "ontology_breaking_change", status: 409 });
  });

  it("cardinality endpoint scopes: descendants match, out-of-scope edges skip, unique honors filters", async () => {
    const db = getDb();
    const f = await createNamespace(db);
    const svc = management(db);
    const { publicId, familyId } = await customerDraft(db, f);
    await svc.createClass(f.orgId, publicId, {
      name: "Branch", parentKey: "bank", properties: [{ name: "name", type: "string", required: true }],
    });
    await svc.createRelation(f.orgId, publicId, { name: "LINKS", subjectClassKey: null, objectClassKey: null });
    await svc.createRule(f.orgId, publicId, "error", {
      schema_version: 1, kind: "relation_cardinality", relation_key: "links", unique: true, subject_class_key: "bank",
    });
    await svc.createRule(f.orgId, publicId, "error", {
      schema_version: 1, kind: "relation_cardinality", relation_key: "links", max: 2, object_class_key: "bank_account",
    });
    await svc.publish(f.orgId, publicId);
    const graph = await createBoundGraph(db, { orgId: f.orgId, parentFamilyId: familyId });
    const { entities, relations } = writeServices(db);
    const ns = graph.namespaceId;
    const bank = await entities.create({ orgId: f.orgId, namespaceId: ns, class: "Bank", name: "Acme", properties: { name: "Acme" }, createdBy: f.userId, status: "published" });
    const branch = await entities.create({ orgId: f.orgId, namespaceId: ns, class: "Branch", name: "Sub", properties: { name: "Sub" }, createdBy: f.userId, status: "published" });
    const acc1 = await entities.create({ orgId: f.orgId, namespaceId: ns, class: "BankAccount", name: "One", properties: { name: "One", number: "1" }, createdBy: f.userId, status: "published" });
    const acc2 = await entities.create({ orgId: f.orgId, namespaceId: ns, class: "BankAccount", name: "Two", properties: { name: "Two", number: "2" }, createdBy: f.userId, status: "published" });
    const acc3 = await entities.create({ orgId: f.orgId, namespaceId: ns, class: "BankAccount", name: "Three", properties: { name: "Three", number: "3" }, createdBy: f.userId, status: "published" });
    const links = (subjectId: number, objectId: number) => relations.create({ orgId: f.orgId, namespaceId: ns, subjectId, objectId, relationType: "LINKS", createdBy: f.userId, status: "published" });

    // Object filter excludes the out-of-scope branch object from the max count:
    // acc1 (in scope) + branch (out of scope) + acc2 (in scope) = 2 <= max.
    await expect(links(bank.id, acc1.id)).resolves.toBeDefined();
    await expect(links(bank.id, branch.id)).resolves.toBeDefined();
    await expect(links(bank.id, acc2.id)).resolves.toBeDefined();
    // A third in-scope object exceeds max=2.
    await expect(links(bank.id, acc3.id)).rejects.toMatchObject({ code: "ontology_rule_violation", status: 422 });

    // Unique scoped to bank subjects: duplicate triples blocked for bank and descendant branch.
    await expect(links(bank.id, acc1.id)).rejects.toMatchObject({ code: "ontology_rule_violation", status: 422 });
    await expect(links(branch.id, acc1.id)).resolves.toBeDefined();
    await expect(links(branch.id, acc1.id)).rejects.toMatchObject({ code: "ontology_rule_violation", status: 422 });

    // Out-of-scope subject (bank_account) skips both rules: duplicates allowed.
    await expect(links(acc1.id, bank.id)).resolves.toBeDefined();
    await expect(links(acc1.id, bank.id)).resolves.toBeDefined();

    // Impact reports an out-of-band unique violation with edge samples (descendant subject in scope).
    const dupPublicId = `rel-${suffix()}`;
    const branchEdge = await sql<{ relation_type_id: string }>`select relation_type_id from relations where subject_id = ${branch.id} and object_id = ${acc1.id} limit 1`.execute(db);
    await sql`
      insert into relations (public_id, org_id, namespace_id, subject_id, relation_type_id, relation_key, object_id, properties, valid_from, visibility, created_by, status)
      values (${dupPublicId}, ${f.orgId}, ${ns}, ${branch.id}, ${Number(branchEdge.rows[0]!.relation_type_id)}, 'links', ${acc1.id}, '{}'::jsonb, now(), 'space', ${f.userId}, 'published')
    `.execute(db);
    const impact = await svc.impact(f.orgId, (await svc.clone(f.orgId, f.userId, publicId)).publicId);
    const uniqueBlocker = impact.blockers.find((b) => b.kind === "rule_violation" && b.rule_kind === "relation_cardinality" && b.object_type === "relation");
    expect(uniqueBlocker).toBeDefined();
    expect(uniqueBlocker!.sample).toContain(dupPublicId);
  });

  it("publish family-name collision and draft rename collision map to clean 409", async () => {
    const db = getDb();
    const f = await createNamespace(db);
    const svc = management(db);
    const a = await svc.create(f.orgId, f.userId, { name: `alpha ${suffix()}` });
    await svc.publish(f.orgId, a.publicId);
    const aName = (await svc.get(f.orgId, a.publicId)).family.name;

    const b = await svc.create(f.orgId, f.userId, { name: `beta ${suffix()}` });
    await svc.publish(f.orgId, b.publicId);
    const b2 = await svc.clone(f.orgId, f.userId, b.publicId);
    // Renaming the v2 draft to family A's name passes the version-scoped unique
    // index but collides on the family scope-name sync at publish.
    await svc.patch(f.orgId, b2.publicId, { name: aName });
    await expect(svc.publish(f.orgId, b2.publicId)).rejects.toMatchObject({ code: "conflict", status: 409 });
    expect((await svc.get(f.orgId, b.publicId)).family.name).not.toBe(aName);
    expect((await svc.get(f.orgId, b2.publicId)).version.status).toBe("draft");

    // A v1 draft rename colliding with another family's same-version name is a
    // clean 409 from the unique index (not a raw driver error).
    const c = await svc.create(f.orgId, f.userId, { name: `gamma ${suffix()}` });
    await expect(svc.patch(f.orgId, c.publicId, { name: aName })).rejects.toMatchObject({ code: "conflict", status: 409 });
  });

  it("deleteClass referenced by child classes or relation endpoints maps to clean 409", async () => {
    const db = getDb();
    const f = await createNamespace(db);
    const svc = management(db);
    const { publicId } = await customerDraft(db, f);
    const parent = await svc.createClass(f.orgId, publicId, { name: "Parent", properties: [] });
    await svc.createClass(f.orgId, publicId, { name: "Child", parentKey: "parent", properties: [] });
    await expect(svc.deleteClass(f.orgId, publicId, parent.id)).rejects.toMatchObject({ code: "conflict", status: 409 });

    const endpoint = await svc.createClass(f.orgId, publicId, { name: "Endpoint", properties: [] });
    await svc.createRelation(f.orgId, publicId, { name: "REF", subjectClassKey: "endpoint", objectClassKey: "endpoint" });
    await expect(svc.deleteClass(f.orgId, publicId, endpoint.id)).rejects.toMatchObject({ code: "conflict", status: 409 });
  });

  it("writer publish gates entity and relation rules as invalid; unbound legacy graphs skip", async () => {
    const db = getDb();
    const f = await createNamespace(db);
    const svc = management(db);
    const { publicId, familyId } = await customerDraft(db, f);
    await seedCustomerDefinitions(db, f, publicId);
    await svc.publish(f.orgId, publicId);
    const graph = await createBoundGraph(db, { orgId: f.orgId, parentFamilyId: familyId });
    const { entities, relations } = writeServices(db);
    const ns = graph.namespaceId;
    const writer = createGraphPublicationWriter(db);
    const fine = await entities.create({ orgId: f.orgId, namespaceId: ns, class: "Customer", name: "Fine", properties: { name: "Fine", age: 30 }, createdBy: f.userId, status: "published" });

    // Entity rule gate on the insert path.
    expect(await writer.publish({
      orgId: f.orgId, namespaceId: ns, targetType: "entity", createdBy: f.userId, confidence: null,
      payload: { class_id: fine.classId, name: "Too Old", properties: { name: "Too Old", age: 200 } },
    })).toMatchObject({
      status: "invalid",
      errors: [expect.objectContaining({ code: "ontology_rule_violation" })],
    });
    const ok = await writer.publish({
      orgId: f.orgId, namespaceId: ns, targetType: "entity", createdBy: f.userId, confidence: null,
      payload: { class_id: fine.classId, name: "Writer Wendy", properties: { name: "Writer Wendy", age: 30 } },
    });
    expect(ok.status).toBe("published");

    // Fact value type gate: age is declared number; a string value is invalid.
    expect(await writer.publish({
      orgId: f.orgId, namespaceId: ns, targetType: "fact", createdBy: f.userId, confidence: null,
      payload: { subject_name: "Fine", subject_tag_id: fine.classId, predicate: "age", value: { type: "string", value: "thirty" } },
    })).toMatchObject({
      status: "invalid",
      errors: [expect.objectContaining({ code: "type_mismatch", field: "value" })],
    });
    expect((await sql<{ id: string }>`select id from facts where namespace_id = ${ns}`.execute(db)).rows).toHaveLength(0);
    const factOk = await writer.publish({
      orgId: f.orgId, namespaceId: ns, targetType: "fact", createdBy: f.userId, confidence: null,
      payload: { subject_name: "Fine", subject_tag_id: fine.classId, predicate: "age", value: { type: "number", value: 30 } },
    });
    expect(factOk.status).toBe("published");

    // Relation cardinality gate: a second ISSUES edge for the same bank subject.
    const bank = await entities.create({ orgId: f.orgId, namespaceId: ns, class: "Bank", name: "Acme", properties: { name: "Acme" }, createdBy: f.userId, status: "published" });
    const acc1 = await entities.create({ orgId: f.orgId, namespaceId: ns, class: "BankAccount", name: "One", properties: { name: "One", number: "1" }, createdBy: f.userId, status: "published" });
    const acc2 = await entities.create({ orgId: f.orgId, namespaceId: ns, class: "BankAccount", name: "Two", properties: { name: "Two", number: "2" }, createdBy: f.userId, status: "published" });
    const edge = await relations.create({ orgId: f.orgId, namespaceId: ns, subjectId: bank.id, objectId: acc1.id, relationType: "ISSUES", createdBy: f.userId, status: "published" });
    const typeId = Number((await sql<{ relation_type_id: string }>`select relation_type_id from relations where public_id = ${edge.publicId}`.execute(db)).rows[0]!.relation_type_id);
    expect(await writer.publish({
      orgId: f.orgId, namespaceId: ns, targetType: "relation", createdBy: f.userId, confidence: null,
      payload: { type_id: typeId, subject_name: "Acme", object_name: "Two", subject_tag_id: bank.classId, object_tag_id: acc2.classId },
    })).toMatchObject({
      status: "invalid",
      errors: [expect.objectContaining({ code: "ontology_rule_violation" })],
    });

    // Legacy unbound graph: no EOV binding -> both gates skip, publish succeeds.
    const ns2 = await createNamespaceInOrg(db, f.orgId);
    const legacyOnt = Number((await sql<{ id: string }>`
      insert into ontologies (public_id, layer, org_id, name, version) values (${`ont-${suffix()}`}, 'customer', ${f.orgId}, ${`legacy-${suffix()}`}, 1) returning id
    `.execute(db)).rows[0]!.id);
    const legacyClass = Number((await sql<{ id: string }>`
      insert into ontology_classes (ontology_id, name, class_key) values (${legacyOnt}, 'Thing', 'thing') returning id
    `.execute(db)).rows[0]!.id);
    const legacyRel = Number((await sql<{ id: string }>`
      insert into ontology_relations (ontology_id, name, relation_key) values (${legacyOnt}, 'LINKS', 'links') returning id
    `.execute(db)).rows[0]!.id);
    await sql`
      insert into knowledge_graphs (public_id, org_id, namespace_id, ontology_id, name, created_by)
      values (${`g-${suffix()}`}, ${f.orgId}, ${ns2.namespaceId}, ${legacyOnt}, 'legacy', ${f.userId})
    `.execute(db);
    const legacyWriter = createGraphPublicationWriter(db);
    const legacyEntity = await legacyWriter.publish({
      orgId: f.orgId, namespaceId: ns2.namespaceId, targetType: "entity", createdBy: f.userId, confidence: null,
      payload: { class_id: legacyClass, name: "Legacy Thing", properties: {} },
    });
    expect(legacyEntity.status).toBe("published");
    const legacyRelation = await legacyWriter.publish({
      orgId: f.orgId, namespaceId: ns2.namespaceId, targetType: "relation", createdBy: f.userId, confidence: null,
      payload: { type_id: legacyRel, subject_name: "Legacy Thing", object_name: "Other Thing", subject_tag_id: legacyClass, object_tag_id: legacyClass },
    });
    expect(legacyRelation.status).toBe("published");
  });
});