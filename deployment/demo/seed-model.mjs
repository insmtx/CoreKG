/** Registers the offline demo model through the public admin API. Idempotent. */
const baseUrl = (process.env.WEB_URL ?? "http://127.0.0.1:8088").replace(/\/+$/, "");
const email = process.env.ADMIN_EMAIL ?? process.env.BOOTSTRAP_ADMIN_EMAIL ?? "admin@corekg.local";
const password = process.env.ADMIN_PASSWORD ?? process.env.BOOTSTRAP_ADMIN_PASSWORD ?? "demo-password";
const domainName = process.env.ADMIN_DOMAIN ?? process.env.BOOTSTRAP_DOMAIN_NAME ?? "";
const modelBaseUrl = process.env.MODEL_BASE_URL ?? "http://fake-model:8080/v1";
const providerName = "demo-fake";
const dimensions = Number(process.env.FAKE_MODEL_DIMENSIONS ?? 1024);
const scenes = [
  { scene: "embedding", model: "demo-embedding", dimensions },
  { scene: "qa", model: "demo-chat", dimensions: null },
  { scene: "rerank", model: "demo-rerank", dimensions: null },
];

async function api(path, { method = "GET", token, body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`${method} ${path} -> ${response.status} ${JSON.stringify(payload)}`);
  }
  return payload;
}

async function login() {
  const response = await api("/v3/auth/login/password", {
    method: "POST",
    body: {
      username: email,
      password,
      ...(domainName === "" ? {} : { domain_name: domainName }),
    },
  });
  if (response.login_status !== "success" || typeof response.jwt_token !== "string") {
    throw new Error(`login failed: ${JSON.stringify(response)}`);
  }
  return response.jwt_token;
}

async function ensureProvider(token) {
  const { items } = await api("/v3/models/providers", { token });
  const existing = items.find((item) => item.name === providerName);
  if (existing !== undefined) return existing.id;
  const created = await api("/v3/models/providers", {
    method: "POST",
    token,
    body: {
      type: "openai_compatible",
      name: providerName,
      base_url: modelBaseUrl,
      api_key: "demo",
      status: "active",
    },
  });
  return created.id;
}

async function ensureProfile(token, providerId, scene) {
  const { items } = await api("/v3/models/profiles", { token });
  if (items.some((item) => item.scene === scene.scene)) return;
  await api("/v3/models/profiles", {
    method: "POST",
    token,
    body: {
      provider_id: providerId,
      scene: scene.scene,
      model: scene.model,
      ...(scene.dimensions === null ? {} : { dimensions: scene.dimensions }),
      is_primary: true,
      status: "active",
    },
  });
}

const token = await login();
const providerId = await ensureProvider(token);
for (const scene of scenes) {
  await ensureProfile(token, providerId, scene);
}
console.log(`demo model ready at ${modelBaseUrl}`);
