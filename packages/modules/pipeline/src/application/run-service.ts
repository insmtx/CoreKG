import { AppError } from "@corekg/framework";
import type { PipelineRepository } from "./ports.js";

const NOT_FOUND = (): AppError => new AppError("not_found", 404, "run_not_found");

export class RunService {
  constructor(private readonly repository: Pick<PipelineRepository, "findRunByPublicId" | "findSteps">) {}

  async get(namespaceId: number, publicId: string) {
    const run = await this.repository.findRunByPublicId(namespaceId, publicId);
    if (run === undefined) {
      throw NOT_FOUND();
    }
    const steps = await this.repository.findSteps(run.id);
    return { run, steps };
  }
}
