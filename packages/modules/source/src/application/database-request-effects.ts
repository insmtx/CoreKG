import type { DatabaseGrantEffects } from "./database-grant-ports.js";
import type { DatabaseRequestRepository } from "./database-request-ports.js";

/** Real grant effects backed by the persistent request table. */
export class DatabaseRequestGrantEffects implements DatabaseGrantEffects {
  constructor(
    private readonly repository: DatabaseRequestRepository,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async applyLevelChange(
    trx: Parameters<DatabaseGrantEffects["applyLevelChange"]>[0],
    input: Parameters<DatabaseGrantEffects["applyLevelChange"]>[1],
  ): Promise<void> {
    if (input.apiKeyId === null || input.before === input.after) {
      return;
    }
    await this.repository.invalidateForApiKey(trx, input.apiKeyId, this.now());
  }

  async completeAccessRequest(
    trx: Parameters<DatabaseGrantEffects["completeAccessRequest"]>[0],
    input: Parameters<DatabaseGrantEffects["completeAccessRequest"]>[1],
  ): Promise<void> {
    await this.repository.completeAccessRequest(trx, {
      requestPublicId: input.requestPublicId,
      apiKeyId: input.apiKeyId,
      connectionId: input.connectionId,
      now: this.now(),
    });
  }
}
