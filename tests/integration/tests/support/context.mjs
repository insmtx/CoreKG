import { randomUUID } from "node:crypto";
import { createClient, poll } from "./client.mjs";

export function testConfig(env = process.env) {
  const missing = [];
  for (const key of ["BASE_URL", "ADMIN_EMAIL", "ADMIN_PASSWORD"]) {
    if ((env[key] ?? "").trim() === "") missing.push(key);
  }
  if (missing.length > 0) throw new Error(`missing test env: ${missing.join(", ")}`);
  return {
    baseUrl: env.BASE_URL.replace(/\/+$/, ""),
    email: env.ADMIN_EMAIL,
    password: env.ADMIN_PASSWORD,
    domainName: env.ADMIN_DOMAIN ?? "",
    runId: env.RUN_ID ?? "local",
  };
}

export function uniqueName(prefix) {
  return `${prefix} ${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`;
}

export async function login({ baseUrl, email, password, domainName }) {
  const client = createClient({ baseUrl });
  const body = await client.post("/v3/auth/login/password", {
    username: email,
    password,
    ...(domainName === "" ? {} : { domain_name: domainName }),
  });
  if (body.login_status !== "success" || typeof body.jwt_token !== "string") {
    throw new Error(`login failed: ${JSON.stringify(body)}`);
  }
  return { token: body.jwt_token, body };
}

/** Logs in and gives each test file its own workspace-scoped space. */
export async function createContext({ prefix = "it", env = process.env } = {}) {
  const config = testConfig(env);
  const { token } = await login(config);
  const client = createClient({ baseUrl: config.baseUrl, token });
  const workspaces = await client.get("/v3/workspaces");
  const workspace = workspaces.items?.[0];
  if (workspace === undefined) throw new Error("no workspace available");
  const space = await client.post("/v3/spaces", { workspace: workspace.id, name: uniqueName(prefix) });
  return {
    config,
    client,
    token,
    workspaceId: workspace.id,
    spaceId: space.id,
    createSpace: async (name = uniqueName(prefix)) =>
      client.post("/v3/spaces", { workspace: workspace.id, name }),
  };
}

/** Polls document detail until the newest version is parsed (and indexed). */
export async function waitForVersion(client, documentId, { indexed = true, timeoutMs = 180_000 } = {}) {
  return poll(
    async () => {
      const detail = await client.get(`/v3/documents/${documentId}`);
      const version = detail.versions?.[0];
      if (version?.parse_status === "failed") {
        throw new Error(`parse failed: ${JSON.stringify(version)}`);
      }
      if (version?.parse_status !== "parsed") return undefined;
      if (indexed && version?.index_status !== "indexed") return undefined;
      return { detail, version };
    },
    { label: `document ${documentId}`, timeoutMs },
  );
}
