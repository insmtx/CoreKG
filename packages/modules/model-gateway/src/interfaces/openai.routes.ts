import { AppError, type AppServer } from "@corekg/framework";
import type { ModelGatewayService } from "../application/model-gateway-service.js";
import type { ModelAuthenticator } from "./authentication.js";

export interface OpenAiRouteDeps {
  gateway: ModelGatewayService;
  authenticator: ModelAuthenticator;
}

/** OpenAI-shaped embeddings (`/v3/embeddings`) and a rerank companion. */
export function registerOpenAiRoutes(app: AppServer, deps: OpenAiRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;

  app.post("/v3/embeddings", { preHandler: authenticate }, async (request) => {
    const caller = principalOf(request);
    const body = objectOf(request.body);
    const texts = textsOf(body.input);
    if (texts.length === 0) {
      throw invalid("input_required");
    }
    const profile = await deps.gateway.primaryProfile(caller.orgId, "embedding");
    if (profile === undefined) {
      throw new AppError("model_profile_not_found", 400, "model_profile_not_found");
    }
    const dimensions = optionalInteger(body, "dimensions");
    if (dimensions !== undefined && dimensions !== profile.dimensions) {
      throw new AppError("embedding_dimension_mismatch", 400, "embedding_dimension_mismatch", {
        expected: profile.dimensions,
        actual: dimensions,
      });
    }

    const { vectors } = await deps.gateway.embed({
      orgId: caller.orgId,
      profileId: profile.id,
      texts,
    });
    const data = vectors.flatMap((vector, index) =>
      vector === null ? [] : [{ object: "embedding", index, embedding: vector }],
    );
    return {
      object: "list",
      data,
      model: profile.model,
      usage: { prompt_tokens: 0, total_tokens: 0 },
    };
  });

  app.post("/v3/rerank", { preHandler: authenticate }, async (request) => {
    const caller = principalOf(request);
    const body = objectOf(request.body);
    const query = optionalString(body, "query");
    if (query === undefined || query === "") {
      throw invalid("query_required");
    }
    const documents = Array.isArray(body.documents)
      ? body.documents.filter((item): item is string => typeof item === "string")
      : [];
    if (documents.length === 0) {
      throw invalid("documents_required");
    }
    const profile = await deps.gateway.primaryProfile(caller.orgId, "rerank");
    if (profile === undefined) {
      throw new AppError("model_profile_not_found", 400, "model_profile_not_found");
    }
    const requested = optionalInteger(body, "top_n") ?? 10;
    const topN = Math.max(1, Math.min(requested, documents.length));
    const results = await deps.gateway.rerank({
      orgId: caller.orgId,
      profileId: profile.id,
      query,
      documents,
      topN,
    });
    return {
      results: results.map((result) => ({
        index: result.index,
        relevance_score: result.score,
      })),
    };
  });
}

const invalid = (message: string): AppError => new AppError("invalid_argument", 400, message);

function objectOf(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

function textsOf(value: unknown): string[] {
  if (typeof value === "string") {
    return value === "" ? [] : [value];
  }
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string" && item !== "");
  }
  return [];
}

function optionalString(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return typeof value === "string" ? value : undefined;
}

function optionalInteger(body: Record<string, unknown>, key: string): number | undefined {
  const value = body[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isInteger(parsed) ? parsed : undefined;
}
