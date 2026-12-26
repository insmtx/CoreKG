import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { PostgresOutboxWriter, withTransaction, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import { PostgresEovBindingRepository } from "../../src/infrastructure/postgres-eov-binding.repository.js";

export interface NamespaceFixture {
  orgId: Id;
  userId: Id;
  namespaceId: Id;
  namespacePublicId: string;
}

const id = (): string => randomUUID().replaceAll("-", "").slice(0, 12);

/** Creates one isolated org/namespace; tests never share fixtures. */
export async function createNamespace(db: Db): Promise<NamespaceFixture> {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
  const org = await sql<{ id: string }>`
    insert into organizations (public_id, name)
    values (${id()}, ${`org ${suffix}`}) returning id
  `.execute(db);
  const orgId = Number(org.rows[0]!.id);
  const user = await sql<{ id: string }>`
    insert into users (public_id, org_id, email)
    values (${id()}, ${orgId}, ${`${suffix}@example.test`}) returning id
  `.execute(db);
  const namespacePublicId = id();
  const namespace = await sql<{ id: string }>`
    insert into namespaces (public_id, org_id, name, created_by)
    values (${namespacePublicId}, ${orgId}, ${`namespace ${suffix}`}, ${Number(user.rows[0]!.id)})
    returning id
  `.execute(db);
  const namespaceId = Number(namespace.rows[0]!.id);
  return {
    orgId,
    userId: Number(user.rows[0]!.id),
    namespaceId,
    namespacePublicId,
  };
}

/** Creates a second org for cross-org visibility tests. */
export async function createOrg(db: Db): Promise<Id> {
  const org = await sql<{ id: string }>`
    insert into organizations (public_id, name)
    values (${id()}, ${`org ${randomUUID().slice(0, 8)}`}) returning id
  `.execute(db);
  return Number(org.rows[0]!.id);
}

/** Creates another namespace in an existing org for cross-namespace isolation tests. */
export async function createNamespaceInOrg(
  db: Db,
  orgId: Id,
): Promise<{ namespaceId: Id; namespacePublicId: string }> {
  const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
  const namespacePublicId = id();
  const namespace = await sql<{ id: string }>`
    insert into namespaces (public_id, org_id, name)
    values (${namespacePublicId}, ${orgId}, ${`namespace ${suffix}`})
    returning id
  `.execute(db);
  const namespaceId = Number(namespace.rows[0]!.id);
  return { namespaceId, namespacePublicId };
}

export interface BoundGraphFixture extends NamespaceFixture {
  graphId: Id;
  graphPublicId: string;
  localOntologyId: Id;
  eovId: Id;
}

/** The seeded platform core family, root of the default member chain. */
export async function platformCoreFamily(db: Db): Promise<Id> {
  const row = await sql<{ id: string }>`
    select ontology_family_id as id from ontologies
    where layer = 'platform' and name = 'core' and version = 1
  `.execute(db);
  return Number(row.rows[0]!.id);
}

/**
 * Namespace + graph with an initial EOV bound through the real writer, so
 * entity/relation writes resolve against a current binding like in production.
 */
export async function createBoundGraph(
  db: Db,
  options: { orgId?: Id; parentFamilyId?: Id } = {},
): Promise<BoundGraphFixture> {
  let f: NamespaceFixture;
  if (options.orgId === undefined) {
    f = await createNamespace(db);
  } else {
    const ns = await createNamespaceInOrg(db, options.orgId);
    const user = await sql<{ id: string }>`
      select id from users where org_id = ${options.orgId} order by id limit 1
    `.execute(db);
    f = { orgId: options.orgId, userId: Number(user.rows[0]!.id), ...ns };
  }
  const parentFamilyId = options.parentFamilyId ?? (await platformCoreFamily(db));
  const local = await sql<{ id: string }>`
    insert into ontologies (public_id, layer, org_id, name, version, parent_family_id)
    values (${id()}, 'customer', ${f.orgId}, ${`graph:${f.namespacePublicId}`}, 1, ${parentFamilyId})
    returning id
  `.execute(db);
  const localOntologyId = Number(local.rows[0]!.id);
  const graph = await sql<{ id: string; public_id: string }>`
    insert into knowledge_graphs (public_id, org_id, namespace_id, ontology_id, name, created_by)
    values (${id()}, ${f.orgId}, ${f.namespaceId}, ${localOntologyId},
            ${`graph ${f.namespacePublicId}`}, ${f.userId})
    returning id, public_id
  `.execute(db);
  const graphId = Number(graph.rows[0]!.id);
  const outbox = new PostgresOutboxWriter();
  const eovId = await withTransaction(db, async (trx) => {
    const repo = new PostgresEovBindingRepository(trx, outbox);
    const context = await repo.loadGraph(graphId);
    return (await repo.rebind(context!, "initial", f.userId)).eovId;
  });
  return {
    ...f,
    graphId,
    graphPublicId: graph.rows[0]!.public_id,
    localOntologyId,
    eovId,
  };
}
