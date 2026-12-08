import { AppError } from "@corekg/framework";
import type { VersionPublisher } from "./ports.js";

export interface PublishServiceDeps {
  publisher?: VersionPublisher;
}

/**
 * Delegates publishing to passage's `publishVersion` port. The switch-current
 * step and the single `passage.created` emission live there, not here.
 */
export class PublishService {
  private readonly publisher: VersionPublisher | undefined;

  constructor(deps: PublishServiceDeps) {
    this.publisher = deps.publisher;
  }

  async publish(input: { versionId: number; actorId?: number }): Promise<void> {
    if (this.publisher === undefined) {
      throw new AppError("publisher_unavailable", 503, "publisher_unavailable");
    }
    await this.publisher.publish(input);
  }
}
