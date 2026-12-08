import type { ProcessingProfile, StageSpec } from "./profile.js";

export interface PipelinePlan {
  profileVersion: number;
  /** 按 profile 中的顺序执行。 */
  stages: StageSpec[];
}

export function compilePlan(profile: ProcessingProfile): PipelinePlan {
  return { profileVersion: profile.version, stages: [...profile.stages] };
}
