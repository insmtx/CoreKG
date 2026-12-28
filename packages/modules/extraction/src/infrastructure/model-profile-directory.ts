import type { Id } from "@corekg/shared";
import type {
  ExtractionModelProfile,
  ExtractionModelProvider,
  ModelProfileDirectory,
} from "../application/ports.js";

/**
 * Structural source satisfied by model-gateway's PostgresModelRepository
 * (getProfile / primaryProfile / getProviderById). The backend injects it so
 * extraction never imports model-gateway.
 */
export interface ModelProfileSource {
  getProfile(orgId: Id, publicId: string): Promise<ExtractionModelProfile | undefined>;
  primaryProfile(orgId: Id, scene: "extraction"): Promise<ExtractionModelProfile | undefined>;
  getProviderById(orgId: Id, id: Id): Promise<ExtractionModelProvider | undefined>;
}

export function createModelProfileDirectory(source: ModelProfileSource): ModelProfileDirectory {
  return {
    getProfile: (orgId, publicId) => source.getProfile(orgId, publicId),
    primaryProfile: (orgId, scene) => source.primaryProfile(orgId, scene),
    getProviderById: (orgId, id) => source.getProviderById(orgId, id),
  };
}