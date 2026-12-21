import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { AgentDirectory } from "../application/agent-directory.js";
import type {
  AgentExecutor,
  AgentPatchFields,
  AgentRepository,
  NewAgent,
} from "../application/agent-service.js";
import type { Agent, AgentStatus } from "../domain/agent.js";

interface AgentRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  name: string;
  description: string | null;
  config: Record<string, unknown>;
  status: AgentStatus;
  created_by: string;
  created_at: Date;
  updated_at: Date;
}

function agentOf(row: AgentRow): Agent {
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    namespaceId: Number(row.namespace_id),
    name: row.name,
    description: row.description,
    config: row.config ?? {},
    status: row.status,
    createdBy: Number(row.created_by),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class PostgresAgentRepository implements AgentRepository, AgentDirectory {
  constructor(private readonly db: Db) {}

  async insert(exec: AgentExecutor, input: NewAgent): Promise<Agent> {
    const rows = await sql<AgentRow>`
      insert into agents (public_id, org_id, namespace_id, name, description, config, created_by)
      values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.name},
        ${input.description}, ${JSON.stringify(input.config)}::jsonb, ${input.createdBy}
      )
      returning *
    `.execute(exec);
    return agentOf(rows.rows[0]!);
  }

  async findActiveByPublicId(
    exec: AgentExecutor,
    orgId: number,
    publicId: string,
  ): Promise<Agent | null> {
    const rows = await sql<AgentRow>`
      select * from agents
      where org_id = ${orgId} and public_id = ${publicId} and status = 'active'
    `.execute(exec);
    return rows.rows[0] ? agentOf(rows.rows[0]) : null;
  }

  async findByPublicIdAny(
    exec: AgentExecutor,
    orgId: number,
    publicId: string,
  ): Promise<Agent | null> {
    const rows = await sql<AgentRow>`
      select * from agents where org_id = ${orgId} and public_id = ${publicId}
    `.execute(exec);
    return rows.rows[0] ? agentOf(rows.rows[0]) : null;
  }

  async findActiveByName(
    exec: AgentExecutor,
    orgId: number,
    name: string,
  ): Promise<Agent | null> {
    const rows = await sql<AgentRow>`
      select * from agents
      where org_id = ${orgId} and name = ${name} and status = 'active'
    `.execute(exec);
    return rows.rows[0] ? agentOf(rows.rows[0]) : null;
  }

  async findById(exec: AgentExecutor, orgId: number, id: number): Promise<Agent | null> {
    const rows = await sql<AgentRow>`
      select * from agents where org_id = ${orgId} and id = ${id}
    `.execute(exec);
    return rows.rows[0] ? agentOf(rows.rows[0]) : null;
  }

  async listActive(exec: AgentExecutor, orgId: number): Promise<Agent[]> {
    const rows = await sql<AgentRow>`
      select * from agents where org_id = ${orgId} and status = 'active'
      order by created_at desc, id desc
    `.execute(exec);
    return rows.rows.map(agentOf);
  }

  /** Active org agents plus every row the caller created (own archived stay visible). */
  async listVisible(exec: AgentExecutor, orgId: number, actorId: number): Promise<Agent[]> {
    const rows = await sql<AgentRow>`
      select * from agents
      where org_id = ${orgId} and (status = 'active' or created_by = ${actorId})
      order by created_at desc, id desc
    `.execute(exec);
    return rows.rows.map(agentOf);
  }

  async patch(exec: AgentExecutor, id: number, fields: AgentPatchFields): Promise<Agent | null> {
    const sets = [sql`updated_at = now()`];
    if (fields.name !== undefined) sets.push(sql`name = ${fields.name}`);
    if (fields.description !== undefined) sets.push(sql`description = ${fields.description}`);
    if (fields.config !== undefined) {
      sets.push(sql`config = ${JSON.stringify(fields.config)}::jsonb`);
    }
    const rows = await sql<AgentRow>`
      update agents set ${sql.join(sets, sql`, `)} where id = ${id} returning *
    `.execute(exec);
    return rows.rows[0] ? agentOf(rows.rows[0]) : null;
  }

  async archive(exec: AgentExecutor, id: number): Promise<void> {
    await sql`
      update agents set status = 'archived', updated_at = now()
      where id = ${id} and status = 'active'
    `.execute(exec);
  }

  // AgentDirectory: pool-bound reads exported to other modules.
  async findByPublicId(orgId: number, publicId: string): Promise<Agent | undefined> {
    return (await this.findActiveByPublicId(this.db, orgId, publicId)) ?? undefined;
  }

  async exists(orgId: number, agentId: number): Promise<boolean> {
    return (await this.findById(this.db, orgId, agentId)) !== null;
  }

  async get(orgId: number, agentId: number): Promise<Agent | undefined> {
    return (await this.findById(this.db, orgId, agentId)) ?? undefined;
  }
}
