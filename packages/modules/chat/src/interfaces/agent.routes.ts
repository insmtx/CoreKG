import { agentCreateSchema, agentPatchSchema } from "@corekg/contracts";
import { AppError, type AppServer } from "@corekg/framework";
import type { FastifyReply } from "fastify";
import type { AgentService } from "../application/agent-service.js";
import type { Agent } from "../domain/agent.js";
import type { ChatAuthenticator } from "./chat.routes.js";

export interface AgentRoutesDeps {
  service: AgentService;
  authenticator: ChatAuthenticator;
}

/** Public DTO: public_id only, never org/user/row numeric ids. */
function agentDto(agent: Agent): Record<string, unknown> {
  return {
    id: agent.publicId,
    name: agent.name,
    description: agent.description,
    config: agent.config,
    status: agent.status,
    created_at: agent.createdAt.toISOString(),
    updated_at: agent.updatedAt.toISOString(),
  };
}

export function registerAgentRoutes(app: AppServer, deps: AgentRoutesDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  app.get("/v3/agents", { preHandler: authenticate }, async (request) => {
    const principal = principalOf(request);
    const agents = await deps.service.list(principal.orgId, { actorId: principal.userId });
    return { items: agents.map(agentDto) };
  });

  app.post(
    "/v3/agents",
    { preHandler: authenticate },
    async (request, reply: FastifyReply) => {
      const parsed = agentCreateSchema.safeParse(request.body ?? {});
      if (!parsed.success) throw new AppError("invalid_argument", 400, "invalid_request");
      const principal = principalOf(request);
      const agent = await deps.service.create({
        orgId: principal.orgId,
        actorId: principal.userId,
        name: parsed.data.name,
        ...(parsed.data.description === undefined ? {} : { description: parsed.data.description }),
        ...(parsed.data.config === undefined ? {} : { config: parsed.data.config }),
      });
      reply.status(201);
      return agentDto(agent);
    },
  );

  app.patch(
    "/v3/agents/:id",
    { preHandler: authenticate },
    async (request) => {
      const parsed = agentPatchSchema.safeParse(request.body ?? {});
      if (!parsed.success) throw new AppError("invalid_argument", 400, "invalid_request");
      const principal = principalOf(request);
      const { id } = request.params as { id: string };
      const agent = await deps.service.patch({
        orgId: principal.orgId,
        actorId: principal.userId,
        ...(principal.sysRole === undefined ? {} : { sysRole: principal.sysRole }),
        publicId: id,
        ...(parsed.data.name === undefined ? {} : { name: parsed.data.name }),
        ...(parsed.data.description === undefined
          ? {}
          : { description: parsed.data.description }),
        ...(parsed.data.config === undefined ? {} : { config: parsed.data.config }),
      });
      return agentDto(agent);
    },
  );

  app.post(
    "/v3/agents/:id/archive",
    { preHandler: authenticate },
    async (request, reply: FastifyReply) => {
      const principal = principalOf(request);
      const { id } = request.params as { id: string };
      await deps.service.archive({
        orgId: principal.orgId,
        actorId: principal.userId,
        ...(principal.sysRole === undefined ? {} : { sysRole: principal.sysRole }),
        publicId: id,
      });
      reply.status(204);
    },
  );
}
