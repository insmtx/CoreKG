import { pathToFileURL } from "node:url";
import { createClient } from "./tests/support/client.mjs";
import { loadConfig } from "./config.mjs";

function providerName(scene, index) {
  return `integration-${scene}-${index}`;
}

/** Creates real providers and one primary profile per scene. Idempotent per run. */
export async function seedModels({ baseUrl, admin, config, log = console.log }) {
  const client = createClient({ baseUrl });
  const login = await client.post("/v3/auth/login/password", {
    username: admin.email,
    password: admin.password,
    ...(admin.domain === "" ? {} : { domain_name: admin.domain }),
  });
  if (login.login_status !== "success" || typeof login.jwt_token !== "string") {
    throw new Error(`login failed: ${JSON.stringify(login)}`);
  }
  client.setToken(login.jwt_token);

  const existingProviders = (await client.get("/v3/models/providers")).items ?? [];
  const existingProfiles = (await client.get("/v3/models/profiles")).items ?? [];
  const scenes = Object.values(config.scenes);

  const providerIds = new Map();
  for (const [index, scene] of scenes.entries()) {
    let provider = existingProviders.find((item) => item.base_url === scene.baseUrl);
    if (provider === undefined) {
      try {
        provider = await client.post("/v3/models/providers", {
          type: "openai_compatible",
          name: providerName(scene.scene, index),
          base_url: scene.baseUrl,
          api_key: scene.apiKey,
        });
      } catch (error) {
        throw new Error(
          `create provider for ${scene.scene} (${scene.baseUrl}) failed: ${error.message}`,
        );
      }
      existingProviders.push(provider);
    }
    providerIds.set(scene.baseUrl, provider.id);
  }

  const profiles = [];
  for (const scene of scenes) {
    let profile = existingProfiles.find((item) => item.scene === scene.scene);
    if (profile === undefined) {
      try {
        profile = await client.post("/v3/models/profiles", {
          provider_id: providerIds.get(scene.baseUrl),
          scene: scene.scene,
          model: scene.model,
          ...(scene.dimensions === null ? {} : { dimensions: scene.dimensions }),
          is_primary: true,
          status: "active",
        });
      } catch (error) {
        throw new Error(
          `create ${scene.scene} profile (model ${scene.model}, host ${hostOf(scene.baseUrl)}) failed: ${error.message}`,
        );
      }
      existingProfiles.push(profile);
    }
    profiles.push({ scene, profile });
  }

  for (const { scene, profile } of profiles) {
    const result = await client.post(`/v3/models/profiles/${profile.id}/test`);
    if (result.ok !== true) {
      throw new Error(
        `model probe failed: scene=${scene.scene} model=${scene.model} host=${hostOf(scene.baseUrl)} error=${result.error ?? "unknown"}`,
      );
    }
    log(`probe ok: ${scene.scene} ${scene.model} (${result.latency_ms}ms)`);
  }

  const embedded = await client.post("/v3/embeddings", { input: ["ping"] });
  const vector = embedded.data?.[0]?.embedding;
  if (!Array.isArray(vector) || vector.length !== 1024) {
    throw new Error(
      `embedding dimension is ${Array.isArray(vector) ? vector.length : "missing"}, the schema requires 1024`,
    );
  }
  log("embedding ok: 1024 dimensions");

  return { profiles: profiles.map((item) => item.profile) };
}

function hostOf(value) {
  try {
    return new URL(value).hostname;
  } catch {
    return value;
  }
}

async function main() {
  const baseUrl = (process.env.BASE_URL ?? "").replace(/\/+$/, "");
  const email = process.env.ADMIN_EMAIL ?? "";
  const password = process.env.ADMIN_PASSWORD ?? "";
  if (baseUrl === "" || email === "" || password === "") {
    throw new Error("BASE_URL, ADMIN_EMAIL and ADMIN_PASSWORD are required");
  }
  const config = loadConfig();
  const result = await seedModels({
    baseUrl,
    admin: { email, password, domain: process.env.ADMIN_DOMAIN ?? "" },
    config,
  });
  console.log(`seeded ${result.profiles.length} model profiles`);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`seed failed: ${error.message}`);
    process.exitCode = 1;
  });
}
