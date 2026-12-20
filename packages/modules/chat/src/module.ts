import {
  allowAllPluginGate,
  withTransaction,
  writeAuditLog,
  type Db,
  type ModuleDefinition,
  type NamespacePluginGate,
} from "@corekg/framework";
import type { ExcelQaService, ExcelQueryPort } from "@corekg/context";
import {
  createDefaultAgentToolRegistry,
  type AgentToolAudit,
} from "./application/agent-tools.js";
import { AgentAnswer, AnswerService } from "./application/answer-service.js";
import type { AgentDirectory } from "./application/agent-directory.js";
import { AgentService } from "./application/agent-service.js";
import { ChatService, type TurnCompletedEvent } from "./application/chat-service.js";
import { PiAgentAnswer } from "./application/pi-agent.js";
import type {
  AgentPluginConfigPort,
  AgentWebToolsPort,
  ChatModelPort,
  ContextPort,
  GraphChatPort,
} from "./application/ports.js";
import { PostgresAgentRepository } from "./infrastructure/postgres-agent.repository.js";
import { PostgresChatRepository } from "./infrastructure/postgres-chat.repository.js";
import { registerAgentRoutes } from "./interfaces/agent.routes.js";
import {
  registerChatRoutes,
  type AuthorizerLike,
  type ChatAuthenticator,
  type NamespaceDirectoryLike,
} from "./interfaces/chat.routes.js";
import { registerOpenAiRoutes } from "./interfaces/openai.routes.js";

type Resolvable<T> = T | ((db: Db) => T);

export interface ChatModuleAgentToolsDeps {
  gate: Resolvable<NamespacePluginGate>;
  configs: Resolvable<AgentPluginConfigPort>;
  web: Resolvable<AgentWebToolsPort>;
}

export interface ChatModuleDeps {
  gateway: Resolvable<ChatModelPort>;
  context: Resolvable<ContextPort>;
  authenticator: Resolvable<ChatAuthenticator>;
  spaces: Resolvable<NamespaceDirectoryLike>;
  authorizer: Resolvable<AuthorizerLike>;
  excel: Resolvable<{ tables: ExcelQueryPort; service: ExcelQaService }>;
  /** Graph query capability for graph mode. */
  graph?: Resolvable<GraphChatPort>;
  /** Namespace plugin gate for non-baseline chat modes; defaults to allow-all. */
  gate?: Resolvable<NamespacePluginGate>;
  /** Optional web tool extensions; gated per namespace by the plugin manifest. */
  agentTools?: ChatModuleAgentToolsDeps;
  /** Lets the backend hand the service to an adapter without a second assembly. */
  onService?: (service: ChatService) => void;
  /** Hands the read-only Agent port to backend wiring (memory / query validation). */
  onAgentDirectory?: (directory: AgentDirectory) => void;
  /** Completed-turn callback (memory auto-extraction); forwarded to ChatService. */
  onTurnCompleted?: (event: TurnCompletedEvent) => Promise<void> | void;
}

export function createChatModule(deps: ChatModuleDeps): ModuleDefinition {
  return {
    name: "chat",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("chat module skipped: DATABASE_URL is not set");
        return;
      }
      const db = context.db;
      const repository = new PostgresChatRepository(db);
      const contextPort = resolve(deps.context, db);
      const model = resolve(deps.gateway, db);
      const excel = resolve(deps.excel, db);
      const graph = deps.graph === undefined ? undefined : resolve(deps.graph, db);
      const audit: AgentToolAudit = async (event) => {
        context.logger.info(
          {
            audit: "chat.agent_tool",
            tool: event.tool,
            plugin_key: event.pluginKey,
            outcome: event.outcome,
            ...(event.errorCode === undefined ? {} : { error_code: event.errorCode }),
            subject_type: event.subject.type,
            subject_id: event.subject.id,
            namespace_ids: event.namespaceIds,
          },
          "chat agent tool call",
        );
        try {
          await withTransaction(db, async (trx) => {
            await writeAuditLog(trx, {
              orgId: event.orgId,
              namespaceId: event.namespaceIds[0] ?? null,
              actorId: event.subject.id,
              action: `agent.tool.${event.tool}`,
              resourceType: "agent_tool",
              decision: {
                plugin_key: event.pluginKey,
                outcome: event.outcome,
                ...(event.errorCode === undefined ? {} : { error_code: event.errorCode }),
                subject_type: event.subject.type,
                namespace_ids: event.namespaceIds,
              },
            });
          });
        } catch (error) {
          context.logger.warn({ err: error, tool: event.tool }, "chat agent tool audit failed");
        }
      };
      const agentTools = deps.agentTools;
      const toolRegistry =
        agentTools === undefined
          ? undefined
          : createDefaultAgentToolRegistry(resolve(agentTools.web, db));
      const piAgent = new PiAgentAnswer({
        context: contextPort,
        model,
        audit,
        ...(toolRegistry === undefined ? {} : { toolRegistry }),
        ...(agentTools === undefined
          ? {}
          : {
              pluginGate: resolve(agentTools.gate, db),
              pluginConfigs: resolve(agentTools.configs, db),
            }),
      });
      const service = new ChatService({
        repository,
        answers: new AnswerService({ context: contextPort, model }),
        agent: new AgentAnswer({ context: contextPort, model }),
        piAgent,
        model,
        excel,
        ...(graph === undefined ? {} : { graph }),
        gate:
          deps.gate === undefined ? allowAllPluginGate : resolve(deps.gate, db),
        ...(deps.onTurnCompleted === undefined
          ? {}
          : {
              onTurnCompleted: deps.onTurnCompleted,
              onTurnCompletedError: (error: unknown) => {
                context.logger.warn({ err: error }, "chat turn-completed hook failed");
              },
            }),
      });
      deps.onService?.(service);
      const authenticator = resolve(deps.authenticator, db);
      const spaces = resolve(deps.spaces, db);
      const authorizer = resolve(deps.authorizer, db);
      const agentRepository = new PostgresAgentRepository(db);
      const agentService = new AgentService({ db, repository: agentRepository });
      deps.onAgentDirectory?.(agentRepository);
      registerAgentRoutes(app, { service: agentService, authenticator });
      registerChatRoutes(app, {
        service,
        repository,
        authenticator,
        spaces,
        authorizer,
        tables: excel.tables,
      });
      registerOpenAiRoutes(app, {
        service,
        authenticator,
        spaces,
        authorizer,
        tables: excel.tables,
      });
      app.healthChecks.push(async () => ({ chat: { streaming: true } }));
    },
  };
}

function resolve<T>(value: Resolvable<T>, db: Db): T {
  return typeof value === "function" ? (value as (db: Db) => T)(db) : value;
}
