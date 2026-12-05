import {
  lexiconCreateSchema,
  lexiconUpdateSchema,
  type LexiconEntryResponse,
  type LexiconListResponse,
} from "@corekg/contracts";
import { AppError, type AppServer } from "@corekg/framework";
import type { FastifyRequest } from "fastify";
import type { LexiconService } from "../application/lexicon-service.js";
import type { LexiconKind, SynonymGroup } from "../domain/lexicon.js";
import type { RetrievalAuthenticator } from "./retrieval.routes.js";

export interface LexiconRouteDeps {
  service: LexiconService;
  authenticator: RetrievalAuthenticator;
}

const invalid = (): AppError => new AppError("invalid_argument", 400, "invalid_request");

function limitOf(raw: unknown): number {
  const value = Number(raw ?? 20);
  if (!Number.isInteger(value)) return 20;
  return Math.min(Math.max(value, 1), 100);
}

function offsetOf(raw: unknown): number {
  const value = Number(raw ?? 0);
  return Number.isInteger(value) && value > 0 ? value : 0;
}

function entryResponse(entry: SynonymGroup): LexiconEntryResponse {
  return {
    id: entry.publicId,
    word: entry.word,
    description: entry.description,
    children: entry.children.map((child) => ({ id: child.publicId, word: child.word })),
    created_at: entry.createdAt.toISOString(),
    updated_at: entry.updatedAt.toISOString(),
  };
}

function paramOf(request: FastifyRequest, name: string): string {
  const value = (request.params as Record<string, string | undefined>)[name];
  if (value === undefined || value === "") {
    throw invalid();
  }
  return value;
}

export function registerLexiconRoutes(app: AppServer, deps: LexiconRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  const register = (path: string, kind: LexiconKind): void => {
    app.get(`${path}`, { preHandler: authenticate }, async (request) => {
      const principal = principalOf(request);
      const query = request.query as Record<string, unknown>;
      const word = typeof query.word === "string" ? query.word : undefined;
      const limit = limitOf(query.limit);
      const offset = offsetOf(query.offset);
      const [items, total] = await Promise.all([
        deps.service.list({ orgId: principal.orgId, kind, word: word ?? "", limit, offset }),
        deps.service.count(principal.orgId, kind, word),
      ]);
      const response: LexiconListResponse = { items: items.map(entryResponse), total };
      return response;
    });

    app.post(`${path}`, { preHandler: authenticate }, async (request) => {
      const parsed = lexiconCreateSchema.safeParse(request.body);
      if (!parsed.success) {
        throw invalid();
      }
      const principal = principalOf(request);
      const entry = await deps.service.create({
        orgId: principal.orgId,
        kind,
        createdBy: principal.userId,
        word: parsed.data.word,
        childWords: parsed.data.child_words,
        description: parsed.data.description,
      });
      return entryResponse(entry);
    });

    app.get(`${path}/:id`, { preHandler: authenticate }, async (request) => {
      const principal = principalOf(request);
      return entryResponse(
        await deps.service.get(principal.orgId, kind, paramOf(request, "id")),
      );
    });

    app.patch(`${path}/:id`, { preHandler: authenticate }, async (request) => {
      const parsed = lexiconUpdateSchema.safeParse(request.body);
      if (!parsed.success) {
        throw invalid();
      }
      const principal = principalOf(request);
      return entryResponse(
        await deps.service.update({
          orgId: principal.orgId,
          kind,
          publicId: paramOf(request, "id"),
          word: parsed.data.word,
          childWords: parsed.data.child_words,
          description: parsed.data.description,
        }),
      );
    });

    app.delete(`${path}/:id`, { preHandler: authenticate }, async (request, reply) => {
      const principal = principalOf(request);
      await deps.service.remove(principal.orgId, kind, paramOf(request, "id"));
      return reply.code(204).send();
    });
  };

  register("/v3/lexicon/synonyms", "synonym");
  register("/v3/lexicon/terms", "major");
}
