import { z } from "zod";

export const artifactContractSchema = z.object({
  key: z.string().min(1),
  type: z.string().min(1),
  schemaVersion: z.string().min(1),
  required: z.boolean(),
  cardinality: z.enum(["one", "many"]),
});

export type ArtifactContract = z.infer<typeof artifactContractSchema>;

export const ARTIFACTS: {
  documentVersion: ArtifactContract;
  ir: ArtifactContract;
  passages: ArtifactContract;
  publishedVersion: ArtifactContract;
} = {
  documentVersion: {
    key: "document_version",
    type: "corekg.document.version",
    schemaVersion: "1.0",
    required: true,
    cardinality: "one",
  },
  ir: {
    key: "ir",
    type: "corekg.document.ir",
    schemaVersion: "1.0",
    required: true,
    cardinality: "one",
  },
  passages: {
    key: "passages",
    type: "corekg.passages",
    schemaVersion: "1.0",
    required: true,
    cardinality: "one",
  },
  publishedVersion: {
    key: "published_version",
    type: "corekg.document.publication",
    schemaVersion: "1.0",
    required: true,
    cardinality: "one",
  },
};
