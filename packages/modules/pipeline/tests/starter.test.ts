import { describe, expect, it, vi } from "vitest";
import type { Db } from "@corekg/framework";
import { createPipelineStarter } from "../src/application/starter.js";
import type { PipelineOrchestrator } from "../src/application/orchestrator.js";
import type { ProfileService } from "../src/application/profile-service.js";
import type { ContentKind, ProcessingProfile } from "../src/domain/profile.js";

const PROFILE = { id: 1, version: 1 } as unknown as ProcessingProfile;
const SPACE_ID = 2;
const VERSION_ID = 4;

const upload = (mimeType: string, fileName: string) => ({
  orgId: 1,
  spaceId: SPACE_ID,
  documentId: 3,
  versionId: VERSION_ID,
  mimeType,
  fileName,
});

function harness(options: {
  profile?: ProcessingProfile;
  serviceReady?: boolean;
  kind?: ContentKind;
} = {}) {
  const start = vi.fn(async () => undefined);
  const effective = vi.fn(async () => options.profile);
  const enqueue = vi.fn(async () => ({ enqueued: true }));
  const contentKindOf = vi.fn(() => options.kind);
  const starter = createPipelineStarter({
    db: {} as Db,
    profiles: () =>
      options.serviceReady === false ? undefined : ({ effective } as unknown as ProfileService),
    contentKindOf,
    orchestrator: () => ({ start } as unknown as PipelineOrchestrator),
    enqueue: () => ({ enqueue }),
  });
  return { starter, start, effective, enqueue, contentKindOf };
}

describe("createPipelineStarter", () => {
  it("starts the pipeline with the resolved profile", async () => {
    const { starter, start, effective, enqueue } = harness({
      profile: PROFILE,
      kind: "text",
    });

    await starter.start(upload("application/pdf", "a.pdf"));

    expect(effective).toHaveBeenCalledWith(SPACE_ID, "text");
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ documentVersionId: VERSION_ID, profile: PROFILE }),
    );
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("falls back to the legacy queue when no profile service is ready", async () => {
    const { starter, start, enqueue } = harness({ kind: "text", serviceReady: false });

    await starter.start(upload("application/pdf", "a.pdf"));

    expect(start).not.toHaveBeenCalled();
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ versionId: VERSION_ID, mimeType: "application/pdf" }),
    );
  });

  it("resolves the profile by the derived excel kind", async () => {
    const { starter, start, effective } = harness({ profile: PROFILE, kind: "excel" });

    await starter.start(
      upload("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "a.xlsx"),
    );

    expect(effective).toHaveBeenCalledWith(SPACE_ID, "excel");
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("falls back to the legacy queue when no content kind is known", async () => {
    const { starter, start, effective, enqueue } = harness({ profile: PROFILE });

    await starter.start(upload("application/octet-stream", "a.bin"));

    expect(effective).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(enqueue).toHaveBeenCalledTimes(1);
  });
});
