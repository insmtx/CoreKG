import { extname } from "node:path";

export class UploadRejected extends Error {
  constructor(readonly reason: "file_type_not_allowed" | "file_too_large") {
    super(reason);
    this.name = "UploadRejected";
  }
}

export type UploadKind = "image" | "attachment" | "avatar" | "logo";

export interface UploadRecord {
  id: number;
  publicId: string;
  orgId: number;
  namespaceId: number;
  /** @deprecated use namespaceId */
  spaceId: number;
  kind: UploadKind;
  purpose: string;
  filename: string;
  mimeType: string;
  size: number;
  storageUri: string;
  createdBy: number;
}

interface UploadRule {
  extensions: readonly string[];
  maxBytes: number;
}

export const UPLOAD_RULES: Readonly<Record<UploadKind, UploadRule>> = {
  image: { extensions: [".jpg", ".jpeg", ".png"], maxBytes: 5 * 1024 * 1024 },
  avatar: { extensions: [".jpg", ".jpeg", ".png"], maxBytes: 5 * 1024 * 1024 },
  logo: { extensions: [".jpg", ".jpeg", ".png"], maxBytes: 5 * 1024 * 1024 },
  attachment: {
    extensions: [
      ".pdf",
      ".txt",
      ".doc",
      ".docx",
      ".ofd",
      ".ppt",
      ".pptx",
      ".md",
      ".log",
      ".json",
      ".csv",
      ".png",
      ".jpg",
      ".jpeg",
      ".mp4",
      ".mov",
    ],
    maxBytes: 500 * 1024 * 1024,
  },
};

export function isUploadKind(value: unknown): value is UploadKind {
  return value === "image" || value === "attachment" || value === "avatar" || value === "logo";
}

export function assertUploadAllowed(input: {
  kind: UploadKind;
  fileName: string;
  size: number;
}): void {
  const rule = UPLOAD_RULES[input.kind];
  if (!rule.extensions.includes(extname(input.fileName).toLowerCase())) {
    throw new UploadRejected("file_type_not_allowed");
  }
  if (input.size > rule.maxBytes) {
    throw new UploadRejected("file_too_large");
  }
}

export function uploadStorageKey(input: {
  orgId: number;
  kind: UploadKind;
  publicId: string;
  fileName: string;
}): string {
  return `org/${input.orgId}/uploads/${input.kind}/${input.publicId}${extname(input.fileName).toLowerCase()}`;
}
