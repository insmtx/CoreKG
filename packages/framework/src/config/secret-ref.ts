/** Credentials never live in config: only env-backed `SOURCE_*` refs do. */
export const SOURCE_REF_PATTERN = /^SOURCE_[A-Z0-9_]+$/;

const PLAIN_SECRET_KEYS = new Set([
  "password",
  "secret",
  "token",
  "api_key",
  "apikey",
  "access_key",
  "secret_key",
  "authorization",
  "credential",
]);

export function isAllowedSourceRef(value: string): boolean {
  return SOURCE_REF_PATTERN.test(value);
}

/**
 * Rejects literal credentials anywhere in a nested config and any `*_ref`
 * that could resolve outside `SOURCE_*`.
 */
export function configSecretError(config: unknown): string | undefined {
  if (typeof config !== "object" || config === null) {
    return undefined;
  }
  for (const [key, value] of Object.entries(config as Record<string, unknown>)) {
    const lower = key.toLowerCase();
    if (lower.endsWith("_ref")) {
      if (typeof value !== "string" || !isAllowedSourceRef(value)) {
        return `${key}_must_start_with_SOURCE_`;
      }
      continue;
    }
    if (PLAIN_SECRET_KEYS.has(lower) && typeof value === "string" && value !== "") {
      return `${key}_must_use_a_SOURCE_ref`;
    }
    if (typeof value === "object" && value !== null) {
      const nested = configSecretError(value);
      if (nested !== undefined) {
        return nested;
      }
    }
  }
  return undefined;
}
