import { AppError } from "@corekg/framework";

export function requireObject(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new AppError("invalid_argument", 400, "expected a JSON object");
  }
  return value as Record<string, unknown>;
}

export function optionalString(
  body: Record<string, unknown>,
  field: string,
): string | undefined {
  const value = body[field];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new AppError("invalid_argument", 400, `${field} must be a string`);
  }
  return value;
}

export function optionalNullableString(
  body: Record<string, unknown>,
  field: string,
): string | null | undefined {
  const value = body[field];
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  if (typeof value !== "string") {
    throw new AppError("invalid_argument", 400, `${field} must be a string`);
  }
  return value;
}

export function requireString(body: Record<string, unknown>, field: string): string {
  const value = optionalString(body, field);
  if (value === undefined || value.trim() === "") {
    throw new AppError("invalid_argument", 400, `${field}_required`);
  }
  return value.trim();
}

export function optionalBoolean(
  body: Record<string, unknown>,
  field: string,
): boolean | undefined {
  const value = body[field];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw new AppError("invalid_argument", 400, `${field} must be a boolean`);
  }
  return value;
}

export function optionalInteger(
  body: Record<string, unknown>,
  field: string,
): number | undefined {
  const value = body[field];
  if (value === undefined || value === null) {
    return undefined;
  }
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed)) {
    throw new AppError("invalid_argument", 400, `${field} must be an integer`);
  }
  return parsed;
}

export function optionalStringArray(
  body: Record<string, unknown>,
  field: string,
): string[] | undefined {
  const value = body[field];
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new AppError("invalid_argument", 400, `${field} must be a string array`);
  }
  return value as string[];
}

export function queryString(
  query: unknown,
  field: string,
): string | undefined {
  return optionalString(requireObject(query), field);
}
