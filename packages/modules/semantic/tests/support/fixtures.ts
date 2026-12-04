import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";

export interface SpaceFixture {
  orgId: Id;
  userId: Id;
  spaceId: Id;
  spacePublicId: string;
}

const id = (): string => randomUUID().replaceAll("-", "").slice(0, 12);

/** Creates one isolated org/workspace/space; tests never share fixtures. */
export async function createSpace(db: Db): Promise<SpaceFixture> {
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
  const spacePublicId = id();
  const space = await sql<{ id: string }>`
    insert into knowledge_spaces (public_id, org_id, workspace_id, name)
    values (${spacePublicId}, ${orgId}, ${workspace.rows[0]!.id}, ${`space ${suffix}`})
    returning id
  `.execute(db);
  return {
    orgId,
    userId: Number(user.rows[0]!.id),
    spaceId: Number(space.rows[0]!.id),
    spacePublicId,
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
