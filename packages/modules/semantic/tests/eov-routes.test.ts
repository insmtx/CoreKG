import { describe, expect, it } from "vitest";
import { AppError, createServer, type NamespacePluginGate } from "@corekg/framework";
import type { EovBindingService } from "../src/application/eov-binding-service.js";
import type { EovGraphView, UpgradeImpact } from "../src/application/graph-binding-ports.js";
import type { GraphService } from "../src/application/graph-service.js";
import type { KnowledgeGraph } from "../src/domain/graph.js";
import type {
  Authenticator,
  Authorizer,
} from "../src/interfaces/http.js";
import { registerOntologyBindingRoutes } from "../src/interfaces/ontology-binding.routes.js";

const caller = { orgId: 1, userId: 9, uinId: 0, employeeId: 0, kind: "user" as const };
const authenticator: Authenticator = {
  authenticate: async () => undefined,
  principalOf: () => caller,
};
const unauthenticated: Authenticator = {
  authenticate: async () => {
    throw new AppError("unauthenticated", 401, "unauthenticated");
  },
  principalOf: () => caller,
};
const allowed: Authorizer = { require: async () => undefined };
const denied: Authorizer = {
  require: async () => {
    throw new AppError("forbidden", 403, "denied");
  },
};
const disabledGate: NamespacePluginGate = {
  isEnabled: async () => false,
  isAnyEnabled: async () => false,
  requireEnabled: async (_ns, key) => {
    throw new AppError("plugin_disabled", 409, `plugin_disabled:${key}`);
  },
};

const graphRow: KnowledgeGraph = {
  id: 1,
  publicId: "g1",
  orgId: 1,
  namespaceId: 2,
  namespacePublicId: "ns1",
  ontologyId: 3,
  ontologyPublicId: "o1",
  ontologyVersion: 1,
  name: "g1",
  description: "",
  status: "active",
  preventSelfReview: false,
  requireReviewerRole: "manager",
  createdBy: 9,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
};

const preview: UpgradeImpact = {
  upgradeAvailable: true,
  currentHash: "hash-old",
  candidateHash: "hash-new",
  members: [{ layer: "industry", version: 2, ontologyPublicId: "ont2" }],
  affected: {
    entityCount: 3,
    relationCount: 1,
    factCount: 1,
    eventCount: 0,
    samples: { entities: ["ent1"], relations: ["rel1"], facts: ["fct1"], events: [] },
  },
  blockers: [{ kind: "removed_class", key: "bank", count: 1, sample: ["ent1"] }],
  blocked: true,
};

const industrySource = { layer: "industry" as const, familyId: 200, ontologyVersionId: 20, version: 1 };
const localSource = { layer: "customer" as const, familyId: null, ontologyVersionId: 3, version: 1 };

const graphView: EovGraphView = {
  eovPublicId: "eov1",
  contentHash: "hash-1",
  createdAt: new Date("2026-01-02T00:00:00Z"),
  resolvedView: {
    schemaVersion: 2,
    classes: [
      {
        key: "bank", name: "Bank", description: "", parentKey: null,
        deprecated: false, inherited: true, source: industrySource,
        properties: [
          { key: "name", name: "name", type: "string", required: true, enumValues: null, isIdentifier: false, source: industrySource },
        ],
      },
      {
        key: "project", name: "Project", description: "", parentKey: null,
        deprecated: false, inherited: false, source: localSource, properties: [],
      },
    ],
    relations: [
      { key: "issues", name: "ISSUES", subjectClassKey: "bank", objectClassKey: "person", matchWeight: 1, excludesMatching: false, source: industrySource, inherited: true },
    ],
    rules: [
      {
        id: 7, severity: "error", inherited: true, source: industrySource,
        rule: { schema_version: 1, kind: "property_enum", class_key: "bank", property_key: "name", values: ["Acme"] },
      },
    ],
    members: [{ ontologyVersionId: 20, familyId: 200, layer: "industry", version: 1 }],
  },
  members: [{ layer: "industry", version: 1, ontologyPublicId: "ont2", familyPublicId: "fam2" }],
  sourceLabels: new Map([
    [20, { ontologyPublicId: "ont2", familyPublicId: "fam2" }],
    // A graph-local row may carry a backfilled family label; the view still reports null.
    [3, { ontologyPublicId: "ontLocal", familyPublicId: "famLocal" }],
  ]),
  history: [
    { changeKind: "upgrade", fromEovPublicId: "eov0", toEovPublicId: "eov1", reason: "because", createdAt: new Date("2026-01-02T00:00:00Z") },
    { changeKind: "initial", fromEovPublicId: null, toEovPublicId: "eov0", reason: null, createdAt: new Date("2026-01-01T00:00:00Z") },
  ],
};

interface BindingCalls {
  preview: number[];
  view: number[];
  accept: Array<{ graphId: number; actorId: number }>;
  rollback: Array<{ graphId: number; targetEovPublicId: string; actorId: number }>;
  gateKeys: string[];
  actions: string[];
}

function server(options: {
  authorizer?: Authorizer;
  auth?: Authenticator;
  gate?: NamespacePluginGate;
  acceptError?: AppError;
  missingGraph?: boolean;
  view?: EovGraphView;
} = {}) {
  const calls: BindingCalls = { preview: [], view: [], accept: [], rollback: [], gateKeys: [], actions: [] };
  const gate: NamespacePluginGate = options.gate ?? {
    isEnabled: async () => true,
    isAnyEnabled: async () => true,
    requireEnabled: async (_ns, key) => {
      calls.gateKeys.push(key);
    },
  };
  const authorizer: Authorizer = {
    require: async (input) => {
      calls.actions.push(input.action);
      return (options.authorizer ?? allowed).require(input);
    },
  };
  const binding = {
    async previewUpgrade(graphId: number) {
      calls.preview.push(graphId);
      return preview;
    },
    async view(graphId: number) {
      calls.view.push(graphId);
      return options.view ?? graphView;
    },
    async acceptUpgrade(input: { graphId: number; actorId: number }) {
      calls.accept.push(input);
      if (options.acceptError !== undefined) throw options.acceptError;
      return { eovId: 42, eovPublicId: "eov-new", bindingEventId: 7 };
    },
    async rollback(input: { graphId: number; targetEovPublicId: string; actorId: number }) {
      calls.rollback.push(input);
      return { eovId: 41, eovPublicId: input.targetEovPublicId, bindingEventId: 8 };
    },
  } as unknown as EovBindingService;
  const graphs = {
    async get(orgId: number, publicId: string) {
      if (options.missingGraph === true || orgId !== 1 || publicId !== "g1") {
        throw new AppError("not_found", 404, "graph not found");
      }
      return graphRow;
    },
  } as unknown as GraphService;
  const app = createServer({
    service: "semantic-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerOntologyBindingRoutes(app, {
    binding,
    graphs,
    authenticator: options.auth ?? authenticator,
    authorizer,
    gate,
  });
  return { app, calls };
}

describe("ontology binding routes", () => {
  it("GET preview returns the public snake_case impact report", async () => {
    const { app, calls } = server();
    const response = await app.inject({ method: "GET", url: "/v3/graphs/g1/ontology-upgrades" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      upgrade_available: true,
      current_hash: "hash-old",
      candidate_hash: "hash-new",
      members: [{ layer: "industry", version: 2, ontology_public_id: "ont2" }],
      affected: {
        entity_count: 3,
        relation_count: 1,
        fact_count: 1,
        event_count: 0,
        samples: { entities: ["ent1"], relations: ["rel1"], facts: ["fct1"], events: [] },
      },
      blockers: [{ kind: "removed_class", key: "bank", count: 1, sample: ["ent1"] }],
      blocked: true,
    });
    expect(calls.preview).toEqual([1]);
    expect(calls.actions).toEqual(["read"]);
    expect(calls.gateKeys).toEqual([]);
  });

  it("GET preview requires namespace read permission", async () => {
    const { app, calls } = server({ authorizer: denied });
    const response = await app.inject({ method: "GET", url: "/v3/graphs/g1/ontology-upgrades" });
    expect(response.statusCode).toBe(403);
    expect(calls.preview).toEqual([]);
  });

  it("POST accept authorizes write, checks the gate and passes the actor", async () => {
    const { app, calls } = server();
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/ontology-upgrades/accept",
      payload: { reason: "looks good" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ eov_public_id: "eov-new", change_kind: "upgrade" });
    expect(calls.accept).toEqual([{ graphId: 1, actorId: 9, reason: "looks good" }]);
    expect(calls.actions).toEqual(["write"]);
    expect(calls.gateKeys).toEqual(["semantic.graph"]);
  });

  it("POST accept is blocked by the plugin gate before any write", async () => {
    const { app, calls } = server({ gate: disabledGate });
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/ontology-upgrades/accept",
      payload: {},
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe("plugin_disabled");
    expect(calls.accept).toEqual([]);
  });

  it("POST accept requires namespace write permission", async () => {
    const { app, calls } = server({ authorizer: denied });
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/ontology-upgrades/accept",
      payload: {},
    });
    expect(response.statusCode).toBe(403);
    expect(calls.accept).toEqual([]);
  });

  it("POST accept surfaces a blocked upgrade as 409 with the impact report", async () => {
    const impact = { blockers: [{ kind: "removed_class", key: "bank", count: 1, sample: ["ent1"] }] };
    const { app } = server({
      acceptError: new AppError("ontology_upgrade_blocked", 409, "ontology upgrade blocked", { impact }),
    });
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/ontology-upgrades/accept",
      payload: {},
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().code).toBe("ontology_upgrade_blocked");
    expect(response.json().details.impact).toEqual(impact);
  });

  it("POST rollback re-points at the requested historical EOV public id", async () => {
    const { app, calls } = server();
    const response = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/ontology-upgrades/rollback",
      payload: { target_eov_public_id: "eov-old" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ eov_public_id: "eov-old", change_kind: "rollback" });
    expect(calls.rollback).toEqual([{ graphId: 1, targetEovPublicId: "eov-old", actorId: 9 }]);
    expect(calls.actions).toEqual(["write"]);
    expect(calls.gateKeys).toEqual(["semantic.graph"]);
  });

  it("POST rollback validates the body strictly", async () => {
    const { app, calls } = server();
    const missing = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/ontology-upgrades/rollback",
      payload: {},
    });
    expect(missing.statusCode).toBe(400);
    const unknown = await app.inject({
      method: "POST",
      url: "/v3/graphs/g1/ontology-upgrades/rollback",
      payload: { target_eov_public_id: "eov-old", bogus: true },
    });
    expect(unknown.statusCode).toBe(400);
    expect(calls.rollback).toEqual([]);
  });

  it("unknown graphs fail closed with 404 on every verb", async () => {
    const { app, calls } = server({ missingGraph: true });
    for (const [method, url, payload] of [
      ["GET", "/v3/graphs/ghost/ontology-upgrades", undefined],
      ["GET", "/v3/graphs/ghost/ontology-view", undefined],
      ["POST", "/v3/graphs/ghost/ontology-upgrades/accept", {}],
      ["POST", "/v3/graphs/ghost/ontology-upgrades/rollback", { target_eov_public_id: "eov-old" }],
    ] as const) {
      const response = await app.inject({ method, url, ...(payload === undefined ? {} : { payload }) });
      expect(response.statusCode).toBe(404);
    }
    expect(calls.preview).toEqual([]);
    expect(calls.view).toEqual([]);
    expect(calls.accept).toEqual([]);
    expect(calls.rollback).toEqual([]);
  });

  it("every route requires authentication", async () => {
    const { app } = server({ auth: unauthenticated });
    for (const [method, url, payload] of [
      ["GET", "/v3/graphs/g1/ontology-upgrades", undefined],
      ["GET", "/v3/graphs/g1/ontology-view", undefined],
      ["POST", "/v3/graphs/g1/ontology-upgrades/accept", {}],
      ["POST", "/v3/graphs/g1/ontology-upgrades/rollback", { target_eov_public_id: "eov-old" }],
    ] as const) {
      const response = await app.inject({ method, url, ...(payload === undefined ? {} : { payload }) });
      expect(response.statusCode).toBe(401);
    }
  });
});

describe("ontology view route", () => {
  const industryDto = { layer: "industry", version: 1, ontology_public_id: "ont2", family_public_id: "fam2" };

  it("GET ontology-view maps the EOV, provenance and history to public snake_case DTOs", async () => {
    const { app, calls } = server();
    const response = await app.inject({ method: "GET", url: "/v3/graphs/g1/ontology-view" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      current: {
        eov_public_id: "eov1",
        content_hash: "hash-1",
        schema_version: 2,
        created_at: "2026-01-02T00:00:00.000Z",
        members: [{ layer: "industry", version: 1, ontology_public_id: "ont2", family_public_id: "fam2" }],
        classes: [
          {
            key: "bank", name: "Bank", description: "", parent_key: null,
            deprecated: false, inherited: true, source: industryDto,
            properties: [
              { key: "name", name: "name", type: "string", required: true, enum_values: null, is_identifier: false, source: industryDto },
            ],
          },
          {
            key: "project", name: "Project", description: "", parent_key: null,
            deprecated: false, inherited: false,
            source: { layer: "customer", version: 1, ontology_public_id: "ontLocal", family_public_id: null },
            properties: [],
          },
        ],
        relations: [
          {
            key: "issues", name: "ISSUES", subject_class_key: "bank", object_class_key: "person",
            match_weight: 1, excludes_matching: false, inherited: true, source: industryDto,
          },
        ],
        rules: [
          {
            id: 7, severity: "error", inherited: true, source: industryDto,
            rule: { schema_version: 1, kind: "property_enum", class_key: "bank", property_key: "name", values: ["Acme"] },
          },
        ],
      },
      history: [
        { change_kind: "upgrade", from_eov_public_id: "eov0", to_eov_public_id: "eov1", reason: "because", created_at: "2026-01-02T00:00:00.000Z" },
        { change_kind: "initial", from_eov_public_id: null, to_eov_public_id: "eov0", reason: null, created_at: "2026-01-01T00:00:00.000Z" },
      ],
    });
    expect(calls.view).toEqual([1]);
    expect(calls.actions).toEqual(["read"]);
  });

  it("GET ontology-view stays open when the plugin gate is disabled (read-only)", async () => {
    const { app, calls } = server({ gate: disabledGate });
    const response = await app.inject({ method: "GET", url: "/v3/graphs/g1/ontology-view" });
    expect(response.statusCode).toBe(200);
    expect(calls.gateKeys).toEqual([]);
  });

  it("GET ontology-view requires namespace read permission", async () => {
    const { app, calls } = server({ authorizer: denied });
    const response = await app.inject({ method: "GET", url: "/v3/graphs/g1/ontology-view" });
    expect(response.statusCode).toBe(403);
    expect(calls.view).toEqual([]);
  });

  it("a source version without a public label fails closed with 500", async () => {
    const unlabeled: EovGraphView = {
      ...graphView,
      resolvedView: {
        ...graphView.resolvedView,
        classes: [{
          key: "bank", name: "Bank", description: "", parentKey: null,
          deprecated: false, inherited: true, properties: [],
          source: { layer: "industry", familyId: 200, ontologyVersionId: 99, version: 1 },
        }],
      },
    };
    const { app } = server({ view: unlabeled });
    const response = await app.inject({ method: "GET", url: "/v3/graphs/g1/ontology-view" });
    expect(response.statusCode).toBe(500);
  });
});
