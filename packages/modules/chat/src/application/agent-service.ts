import type { Transaction } from "kysely";
import {
  AppError,
  PostgresOutboxWriter,
  createId,
  getRequestContext,
  withTransaction,
  writeAuditLog,
  type Database,
  type Db,
  type OutboxWriter,
} from "@corekg/framework";
import type { EventType, EventEnvelope } from "@corekg/contracts";
import type { Agent } from "../domain/agent.js";

export type AgentExecutor = Db | Transaction<Database>;

export interface NewAgent {
  publicId: string;
  orgId: number;
  namespaceId: number;
  name: string;
  description: string | null;
  config: Record<string, unknown>;
  createdBy: number;
}

export interface AgentPatchFields {
  name?: string;
  description?: string | null;
  config?: Record<string, unknown>;
}

/** Persistence port; implemented by infrastructure/postgres-agent.repository. */
export interface AgentRepository {
  insert(exec: AgentExecutor, input: NewAgent): Promise<Agent>;
  findActiveByPublicId(exec: AgentExecutor, orgId: number, publicId: string): Promise<Agent | null>;
  findByPublicIdAny(exec: AgentExecutor, orgId: number, publicId: string): Promise<Agent | null>;
  findActiveByName(exec: AgentExecutor, orgId: number, name: string): Promise<Agent | null>;
  findById(exec: AgentExecutor, orgId: number, id: number): Promise<Agent | null>;
  listActive(exec: AgentExecutor, orgId: number): Promise<Agent[]>;
  listVisible(exec: AgentExecutor, orgId: number, actorId: number): Promise<Agent[]>;
  patch(exec: AgentExecutor, id: number, fields: AgentPatchFields): Promise<Agent | null>;
  archive(exec: AgentExecutor, id: number): Promise<void>;
}

const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);
const NOT_FOUND = (): AppError => new AppError("agent_not_found", 404, "agent_not_found");
const FORBIDDEN = (): AppError => new AppError("permission_denied", 403, "agent_not_authorized");
const CONFLICT = (): AppError =>
  new AppError("agent_name_conflict", 409, "an active agent with this name exists");

export interface CreateAgentInput {
  orgId: number;
  actorId: number;
  name: string;
  description?: string;
  config?: Record<string, unknown>;
}

export interface PatchAgentInput {
  orgId: number;
  actorId: number;
  /** sys_admin may patch/archive anyone's agent; everyone else only their own. */
  sysRole?: string;
  publicId: string;
  name?: string;
  description?: string | null;
  config?: Record<string, unknown>;
}

export interface AgentServiceDeps {
  db: Db;
  repository: AgentRepository;
  outbox?: OutboxWriter;
  now?: () => Date;
}

/**
 * Owner module for the first-class Agent resource (design §6.3). Writes are
 * transactional with audit + outbox. Archived agents keep their row so memory
 * references stay resolvable, but leave the active name space and active
 * lookups. The repository doubles as the public AgentDirectory.
 */
export class AgentService {
  private readonly repository: AgentRepository;
  private readonly outbox: OutboxWriter;
  private readonly clock: () => Date;

  constructor(private readonly deps: AgentServiceDeps) {
    this.repository = deps.repository;
    this.outbox = deps.outbox ?? new PostgresOutboxWriter();
    this.clock = deps.now ?? (() => new Date());
  }

  async create(input: CreateAgentInput): Promise<Agent> {
    const name = validName(input.name);
    return withTransaction(this.deps.db, async (trx) => {
      if ((await this.repository.findActiveByName(trx, input.orgId, name)) !== null) {
        throw CONFLICT();
      }
      const agent = await this.repository.insert(trx, {
        publicId: createId(),
        orgId: input.orgId,
        namespaceId: 0,
        name,
        description: input.description ?? null,
        config: input.config ?? {},
        createdBy: input.actorId,
      });
      await writeAuditLog(trx, {
        orgId: agent.orgId,
        namespaceId: agent.namespaceId,
        actorId: input.actorId,
        action: "agent.created",
        resourceType: "agent",
        resourceId: agent.id,
        after: { name: agent.name, status: agent.status },
      });
      await this.append(trx, "agent.created", agent, 1, { name: agent.name });
      return agent;
    }).catch((error: unknown) => {
      throw asConflictOnRace(error);
    });
  }

  /** Active org agents; with a caller also that caller's own archived rows. */
  async list(orgId: number, caller?: { actorId: number }): Promise<Agent[]> {
    return caller === undefined
      ? this.repository.listActive(this.deps.db, orgId)
      : this.repository.listVisible(this.deps.db, orgId, caller.actorId);
  }

  async patch(input: PatchAgentInput): Promise<Agent> {
    if (input.name === undefined && input.description === undefined && input.config === undefined) {
      throw INVALID("at least one field is required");
    }
    return withTransaction(this.deps.db, async (trx) => {
      const agent = await this.repository.findActiveByPublicId(trx, input.orgId, input.publicId);
      if (agent === null) throw NOT_FOUND();
      if (!canManage(agent, input.actorId, input.sysRole)) throw FORBIDDEN();
      const fields: AgentPatchFields = {};
      if (input.name !== undefined) {
        const name = validName(input.name);
        if (name !== agent.name) {
          if ((await this.repository.findActiveByName(trx, input.orgId, name)) !== null) {
            throw CONFLICT();
          }
          fields.name = name;
        }
      }
      if (input.description !== undefined) fields.description = input.description;
      if (input.config !== undefined) fields.config = input.config;
      const updated = await this.repository.patch(trx, agent.id, fields);
      if (updated === null) throw NOT_FOUND();
      await writeAuditLog(trx, {
        orgId: agent.orgId,
        namespaceId: agent.namespaceId,
        actorId: input.actorId,
        action: "agent.updated",
        resourceType: "agent",
        resourceId: agent.id,
        before: { name: agent.name, description: agent.description },
        after: { name: updated.name, description: updated.description },
      });
      await this.append(trx, "agent.updated", updated, 2, { name: updated.name });
      return updated;
    }).catch((error: unknown) => {
      throw asConflictOnRace(error);
    });
  }

  /** Idempotent: archiving an archived agent succeeds without re-emitting. */
  async archive(input: {
    orgId: number;
    actorId: number;
    sysRole?: string;
    publicId: string;
  }): Promise<void> {
    await withTransaction(this.deps.db, async (trx) => {
      const agent = await this.repository.findByPublicIdAny(trx, input.orgId, input.publicId);
      if (agent === null) throw NOT_FOUND();
      if (!canManage(agent, input.actorId, input.sysRole)) throw FORBIDDEN();
      if (agent.status !== "active") return;
      await this.repository.archive(trx, agent.id);
      await writeAuditLog(trx, {
        orgId: agent.orgId,
        namespaceId: agent.namespaceId,
        actorId: input.actorId,
        action: "agent.archived",
        resourceType: "agent",
        resourceId: agent.id,
        before: { status: "active" },
        after: { status: "archived" },
      });
      await this.append(trx, "agent.archived", agent, 3, {});
    });
  }

  private async append(
    trx: Transaction<Database>,
    eventType: EventType,
    agent: Agent,
    aggregateVersion: number,
    extra: Record<string, unknown>,
  ): Promise<void> {
    const event: EventEnvelope = {
      event_id: createId(),
      event_type: eventType,
      event_version: 1,
      aggregate_type: "agent",
      aggregate_id: String(agent.id),
      aggregate_version: aggregateVersion,
      org_id: String(agent.orgId),
      namespace_id: String(agent.namespaceId),
      occurred_at: this.clock().toISOString(),
      trace_id: getRequestContext()?.traceId ?? createId(),
      // Metadata only; internal agent_id per the authoritative event rule.
      payload: { agent_id: String(agent.id), ...extra },
    };
    await this.outbox.append(trx, event);
  }
}

function canManage(agent: Agent, actorId: number, sysRole?: string): boolean {
  return sysRole === "sys_admin" || agent.createdBy === actorId;
}

function validName(name: string): string {
  const trimmed = typeof name === "string" ? name.trim() : "";
  if (trimmed.length === 0 || trimmed.length > 128) {
    throw INVALID("name must be 1-128 characters");
  }
  return trimmed;
}

function asConflictOnRace(error: unknown): unknown {
  // uk_agents_active_name lost a create/patch race: report it as 409.
  if (typeof error === "object" && error !== null && (error as { code?: string }).code === "23505") {
    return CONFLICT();
  }
  return error;
}
