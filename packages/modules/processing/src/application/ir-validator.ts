import { documentIrSchema, type DocumentIr } from "@corekg/contracts";
import { AppError } from "@corekg/framework";

/** Rejects the whole document when any rule fails; there is no partial accept. */
export function validateIr(value: unknown): DocumentIr {
  const parsed = documentIrSchema.safeParse(value);
  if (!parsed.success) {
    throw new AppError("invalid_ir", 422, "invalid_ir", {
      issues: parsed.error.issues.slice(0, 20).map((issue) => issue.message),
    });
  }
  return parsed.data;
}
