import { sql } from "kysely";
import { expect, it } from "vitest";
import { PostgresGraphRepository } from "../../src/infrastructure/postgres-graph.repository.js";
import { PostgresOntologyRepository } from "../../src/infrastructure/postgres-ontology.repository.js";
import { createGraphDirectory } from "../../src/infrastructure/graph-directory.js";
import { createNamespace, createNamespaceInOrg } from "../support/fixtures.js";
import { describeDb, useTestDb } from "../support/db.js";

describeDb("graph containers", () => {
  const getDb = useTestDb();

  it("writes a namespace container directly and isolates lists by namespace", async () => {
    const db = getDb();
    const f = await createNamespace(db);
    const other = await createNamespaceInOrg(db, f.orgId);
    const ontologies = new PostgresOntologyRepository(db);
    const graphs = new PostgresGraphRepository(db);
    const ontology = await ontologies.insertCustomerOntology({
      orgId: f.orgId,
      name: `graph:${f.namespacePublicId}`,
    });

    const graph = await graphs.insert({
      orgId: f.orgId,
      namespaceId: f.namespaceId,
      ontologyId: ontology.id,
      name: "demo",
      description: "",
      createdBy: f.userId,
    });
    expect(graph.namespaceId).toBe(f.namespaceId);
    expect(graph.namespacePublicId).toBe(f.namespacePublicId);

    const row = await sql<{ space_id: string; namespace_id: string }>`
      select space_id, namespace_id from knowledge_graphs where id = ${graph.id}
    `.execute(db);
    expect(Number(row.rows[0]!.space_id)).toBe(f.namespaceId);
    expect(Number(row.rows[0]!.namespace_id)).toBe(f.namespaceId);

    const directory = createGraphDirectory(db);
    await expect(directory.findByNamespace(f.orgId, f.namespaceId)).resolves.toMatchObject({
      id: graph.id,
      namespaceId: f.namespaceId,
    });

    const listed = await graphs.list({
      orgId: f.orgId,
      namespaceIds: [f.namespaceId],
      cursor: undefined,
      limit: 50,
    });
    expect(listed.items.map((item) => item.publicId)).toEqual([graph.publicId]);

    const elsewhere = await graphs.list({
      orgId: f.orgId,
      namespaceIds: [other.namespaceId],
      cursor: undefined,
      limit: 50,
    });
    expect(elsewhere.items).toHaveLength(0);
  });
});
