import type { Db, ModuleDefinition } from "@corekg/framework";
import type { ChatService } from "@corekg/chat";
import type { AuthorizerLike, DocumentAuthenticator, DocumentService } from "@corekg/document";
import { createLegacyMappingRepository } from "@corekg/gateway";
import type { RetrievalService } from "@corekg/retrieval";
import { registerLegacyRoutes } from "./routes.js";

export interface LegacyModuleDeps {
  /** Document, chat and retrieval register before this module; any miss turns it off. */
  services: () => {
    retrieval: RetrievalService | undefined;
    documents: DocumentService | undefined;
    chat: ChatService | undefined;
  };
  authenticator: (db: Db) => DocumentAuthenticator;
  authorizer: (db: Db) => AuthorizerLike;
  env?: NodeJS.ProcessEnv;
}

const DEFAULT_ENDPOINTS = ["Search", "ListFile", "UploadFile", "CreateChat"];
const DEFAULT_SUNSET = "2027-06-30";

export function createLegacyModule(deps: LegacyModuleDeps): ModuleDefinition {
  return {
    name: "legacy",
    register(app, context) {
      if (context.db === undefined) {
        context.logger.warn("legacy module skipped: DATABASE_URL is not set");
        return;
      }
      const { retrieval, documents, chat } = deps.services();
      if (retrieval === undefined || documents === undefined || chat === undefined) {
        context.logger.warn("legacy module skipped: a source module did not register");
        return;
      }
      const env = deps.env ?? process.env;
      const db = context.db;
      registerLegacyRoutes(app, {
        enabled: enabledOf(env),
        sunset: env.LEGACY_SUNSET?.trim() || DEFAULT_SUNSET,
        retrieval,
        documents,
        chat,
        mappings: createLegacyMappingRepository(db),
        authenticator: deps.authenticator(db),
        authorizer: deps.authorizer(db),
      });
    },
  };
}

/** `LEGACY_ENDPOINTS` is a comma list; unset keeps all on, `none` turns all off. */
function enabledOf(env: NodeJS.ProcessEnv): Set<string> {
  const raw = env.LEGACY_ENDPOINTS?.trim();
  if (raw === undefined) return new Set(DEFAULT_ENDPOINTS);
  if (raw === "" || raw.toLowerCase() === "none") return new Set();
  return new Set(
    raw
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item !== ""),
  );
}
