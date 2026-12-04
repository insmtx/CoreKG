import { AppError } from "../errors/app-error.js";

const METADATA_HOSTS = new Set(["metadata.google.internal", "metadata", "fd00:ec2::254"]);

/** IPv4/IPv6 literal that must not be reached from a fetched URL. */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "[::1]" ||
    host === "::1" ||
    host === "[::]" ||
    host === "::"
  ) {
    return true;
  }
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4 !== null) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  // IPv6 unique-local (fc00::/7) and link-local (fe80::/10); IPv4-mapped literals
  // keep their dotted tail in url.hostname.
  return (
    host.startsWith("[fc") ||
    host.startsWith("[fd") ||
    host.startsWith("[fe8") ||
    host.startsWith("[fe9") ||
    host.startsWith("[fea") ||
    host.startsWith("[feb")
  );
}

/**
 * http(s) with no embedded credentials. `allowPrivate` keeps self-hosted model
 * providers reachable; source connectors must leave it false.
 */
export function isHttpUrl(
  value: string,
  options: { allowPrivate?: boolean } = {},
): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return false;
    }
    if (url.username !== "" || url.password !== "") {
      return false;
    }
    const host = url.hostname.toLowerCase();
    if (METADATA_HOSTS.has(host)) {
      return false;
    }
    return options.allowPrivate === true || !isPrivateHost(host);
  } catch {
    return false;
  }
}

/** A URL a server may fetch on a user's behalf: public http(s) only. */
export function assertPublicHttpUrl(value: string): URL {
  if (!isHttpUrl(value)) {
    throw new AppError("invalid_argument", 400, "invalid_url");
  }
  return new URL(value);
}
