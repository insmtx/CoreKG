import { describe, expect, it, vi } from "vitest";
import type { Db, ObjectStoragePort } from "@corekg/framework";
import type { PipelineOrchestrator, ProcessingProfile, ProfileService } from "@corekg/pipeline";
import { createPipelineStarter } from "../src/pipeline-starter.js";

const PROFILE = { id: 1, version: 1 } as unknown as ProcessingProfile;
const SPACE_ID = 2;
const VERSION_ID = 4;

function harness(options: { profile?: ProcessingProfile } = {}) {
  const start = vi.fn(async () => undefined);
  const effective = vi.fn(async () => options.profile);
  const enqueue = vi.fn(async () => ({ enqueued: true }));
  const starter = createPipelineStarter({
    db: {} as Db,
    storage: {} as ObjectStoragePort,
    profiles: () =>
      options.profile === undefined
        ? undefined
        : ({ effective } as unknown as ProfileService),
    orchestrator: () => ({ start } as unknown as PipelineOrchestrator),
    enqueue: () => ({ enqueue }),
  });
  return { starter, start, effective, enqueue };
}

const upload = (mimeType: string, fileName: string) => ({
  orgId: 1,
  spaceId: SPACE_ID,
  documentId: 3,
  versionId: VERSION_ID,
  mimeType,
  fileName,
  contentKind: "text" as const,
});

describe("pipeline starter", () => {
  it("starts the pipeline with the resolved profile", async () => {
    const { starter, start, effective, enqueue } = harness({ profile: PROFILE });

    await starter.start(upload("application/pdf", "a.pdf"));

    expect(effective).toHaveBeenCalledWith(SPACE_ID, "text");
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ documentVersionId: VERSION_ID, profile: PROFILE }),
    );
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("falls back to the legacy queue when no profile service is ready", async () => {
    const { starter, start, enqueue } = harness();

    await starter.start(upload("application/pdf", "a.pdf"));

    expect(start).not.toHaveBeenCalled();
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ versionId: VERSION_ID, mimeType: "application/pdf" }),
    );
  });

  it("derives excel from the mime instead of the contentKind field", async () => {
    const { starter, start, effective } = harness({ profile: PROFILE });

    await starter.start(
      upload("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "a.xlsx"),
    );

    expect(effective).toHaveBeenCalledWith(SPACE_ID, "excel");
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("falls back to the legacy queue for unsupported input", async () => {
    const { starter, start, effective, enqueue } = harness({ profile: PROFILE });

    await starter.start(upload("application/octet-stream", "a.bin"));

    expect(effective).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(enqueue).toHaveBeenCalledTimes(1);
  });
});
