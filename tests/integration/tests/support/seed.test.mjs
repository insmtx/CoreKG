import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { loadConfig } from "../../config.mjs";
import { seedModels } from "../../seed.mjs";

function config() {
  return loadConfig({
    MODEL_BASE_URL: "https://model.example.com/v1",
    MODEL_API_KEY: "secret",
    MODEL_QA_MODEL: "qa",
    MODEL_EMBEDDING_MODEL: "embed",
    MODEL_RERANK_MODEL: "rerank",
    MODEL_EXTRACTION_MODEL: "extract",
    MODEL_EMBEDDING_DIMENSIONS: "1024",
    JUDGE_ENABLED: "false",
  });
}

function readBody(request) {
  return new Promise((resolve) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => resolve(chunks.length === 0 ? {} : JSON.parse(Buffer.concat(chunks).toString("utf8"))));
  });
}

async function withServer(handler, fn) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function snapshot() {
  return { providers: [], profiles: [], probes: 0, failScene: null };
}

function handlerFor(state) {
  return async (request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    const body = await readBody(request);
    response.setHeader("content-type", "application/json");
    if (url.pathname === "/v3/auth/login/password") {
      response.end(JSON.stringify({ login_status: "success", jwt_token: "token" }));
      return;
    }
    if (url.pathname === "/v3/models/providers" && request.method === "GET") {
      response.end(JSON.stringify({ items: state.providers }));
      return;
    }
    if (url.pathname === "/v3/models/providers" && request.method === "POST") {
      const provider = { id: `prov-${state.providers.length + 1}`, base_url: body.base_url, name: body.name };
      state.providers.push(provider);
      response.end(JSON.stringify(provider));
      return;
    }
    if (url.pathname === "/v3/models/profiles" && request.method === "GET") {
      response.end(JSON.stringify({ items: state.profiles }));
      return;
    }
    if (url.pathname === "/v3/models/profiles" && request.method === "POST") {
      const profile = {
        id: `prof-${state.profiles.length + 1}`,
        scene: body.scene,
        model: body.model,
        dimensions: body.dimensions ?? null,
      };
      state.profiles.push(profile);
      response.end(JSON.stringify(profile));
      return;
    }
    if (url.pathname.endsWith("/test") && request.method === "POST") {
      const id = url.pathname.split("/")[4];
      const profile = state.profiles.find((item) => item.id === id);
      state.probes += 1;
      const ok = profile?.scene !== state.failScene;
      response.end(JSON.stringify(ok ? { ok: true, latency_ms: 1 } : { ok: false, error: "boom" }));
      return;
    }
    if (url.pathname === "/v3/embeddings") {
      response.end(JSON.stringify({ data: [{ embedding: new Array(1024).fill(0) }] }));
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ code: "not_found" }));
  };
}

test("creates one provider and four profiles, then is idempotent", async () => {
  const state = snapshot();
  await withServer(handlerFor(state), async (baseUrl) => {
    const admin = { email: "a@b.c", password: "pw", domain: "" };
    await seedModels({ baseUrl, admin, config: config(), log: () => {} });
    assert.equal(state.providers.length, 1);
    assert.deepEqual(state.profiles.map((item) => item.scene).sort(), ["embedding", "extraction", "qa", "rerank"]);
    assert.equal(state.probes, 4);

    await seedModels({ baseUrl, admin, config: config(), log: () => {} });
    assert.equal(state.providers.length, 1);
    assert.equal(state.profiles.length, 4);
    assert.equal(state.probes, 8);
  });
});

test("reports scene and host when a probe fails", async () => {
  const state = snapshot();
  state.failScene = "rerank";
  await withServer(handlerFor(state), async (baseUrl) => {
    await assert.rejects(
      () => seedModels({ baseUrl, admin: { email: "a@b.c", password: "pw", domain: "" }, config: config(), log: () => {} }),
      (error) => {
        assert.match(error.message, /scene=rerank/);
        assert.match(error.message, /model\.example\.com/);
        return true;
      },
    );
  });
});
