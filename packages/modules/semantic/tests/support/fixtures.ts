import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";

export interface NamespaceFixture {
  orgId: Id;
  userId: Id;
  namespaceId: Id;
  namespacePublicId: string;
}

const id = (): string => randomUUID().replaceAll("-", "").slice(0, 12);

/** Creates one isolated org/workspace/namespace; tests never share fixtures. */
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
  const workspace = await sql<{ id: string }>`
    insert into knowledge_workspaces (public_id, org_id, name)
    values (${id()}, ${orgId}, ${`ws ${suffix}`}) returning id
  `.execute(db);
  const namespacePublicId = id();
  const namespace = await sql<{ id: string }>`
    insert into namespaces (public_id, org_id, name, created_by)
    values (${namespacePublicId}, ${orgId}, ${`namespace ${suffix}`}, ${Number(user.rows[0]!.id)})
    returning id
  `.execute(db);
  const namespaceId = Number(namespace.rows[0]!.id);
  await sql`
    insert into knowledge_spaces (id, public_id, org_id, workspace_id, name)
    values (${namespaceId}, ${namespacePublicId}, ${orgId}, ${workspace.rows[0]!.id}, ${`namespace ${suffix}`})
  `.execute(db);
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
  const workspace = await sql<{ id: string }>`
    insert into knowledge_workspaces (public_id, org_id, name)
    values (${id()}, ${orgId}, ${`ws ${suffix}`}) returning id
  `.execute(db);
  const namespacePublicId = id();
  const namespace = await sql<{ id: string }>`
    insert into namespaces (public_id, org_id, name)
    values (${namespacePublicId}, ${orgId}, ${`namespace ${suffix}`})
    returning id
  `.execute(db);
  const namespaceId = Number(namespace.rows[0]!.id);
  await sql`
    insert into knowledge_spaces (id, public_id, org_id, workspace_id, name)
    values (${namespaceId}, ${namespacePublicId}, ${orgId}, ${workspace.rows[0]!.id}, ${`namespace ${suffix}`})
  `.execute(db);
  return { namespaceId, namespacePublicId };
}
