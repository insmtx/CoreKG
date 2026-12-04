import type { Db, ModuleDefinition } from "@corekg/framework";
import { AnswerService } from "./application/answer-service.js";
import { ChatService } from "./application/chat-service.js";
import type { ChatModelPort, ContextPort } from "./application/ports.js";
import { PostgresChatRepository } from "./infrastructure/postgres-chat.repository.js";
import {
  registerChatRoutes,
  type AuthorizerLike,
  type ChatAuthenticator,
  type SpaceDirectoryLike,
} from "./interfaces/chat.routes.js";

type Resolvable<T> = T | ((db: Db) => T);

export interface ChatModuleDeps {
  gateway: Resolvable<ChatModelPort>;
  context: Resolvable<ContextPort>;
  authenticator: Resolvable<ChatAuthenticator>;
  spaces: Resolvable<SpaceDirectoryLike>;
  authorizer: Resolvable<AuthorizerLike>;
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
      const service = new ChatService({
        repository,
        answers: new AnswerService({
          context: resolve(deps.context, db),
          model: resolve(deps.gateway, db),
        }),
        model: resolve(deps.gateway, db),
      });
      registerChatRoutes(app, {
        service,
        repository,
        authenticator: resolve(deps.authenticator, db),
        spaces: resolve(deps.spaces, db),
        authorizer: resolve(deps.authorizer, db),
      });
      app.healthChecks.push(async () => ({ chat: { streaming: true } }));
    },
  };
}

function resolve<T>(value: Resolvable<T>, db: Db): T {
  return typeof value === "function" ? (value as (db: Db) => T)(db) : value;
}
