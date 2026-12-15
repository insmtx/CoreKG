import type { ContentKind, ProcessingProfile, StageSpec } from "./profile.js";

export interface PipelinePlan {
  profileId: number;
  profilePublicId: string;
  profileVersion: number;
  contentKind: ContentKind;
  stages: StageSpec[];
}

export function compilePlan(profile: ProcessingProfile): PipelinePlan {
  return {
    profileId: profile.id,
    profilePublicId: profile.publicId,
    profileVersion: profile.version,
    contentKind: profile.contentKind,
    stages: profile.stages.map((stage) => ({
      kind: stage.kind,
      plugin: stage.plugin,
      config: { ...stage.config },
    })),
  };
}
