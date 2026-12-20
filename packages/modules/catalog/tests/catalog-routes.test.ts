import { sql } from "kysely";
import { beforeEach, describe, expect, it } from "vitest";
import {
  AppError,
  createId,
  createServer,
  type Db,
} from "@corekg/framework";
import {
  catalogAssetResponseSchema,
  catalogLineageResponseSchema,
  DATA_CLASSES,
  retentionPolicyResponseSchema,
} from "@corekg/contracts";
import type { AuthorizerPrincipal, SensitivityLevel } from "@corekg/permission";
import { CatalogService, PostgresCatalogRepository } from "../src/index.js";
import { registerCatalogRoutes } from "../src/interfaces/catalog.routes.js";
import { authorizerSensitivityGate } from "../src/module.js";
import { describeDb, useTestDb } from "./support/db.js";

interface Harness {
  app: ReturnType<typeof createServer>;
  orgId: number;
  nsA: number;
  nsB: number;
  nsC: number;
  service: CatalogService;
  setPrincipal: (principal: AuthorizerPrincipal) => void;
}

const user = (orgId: number): AuthorizerPrincipal => ({
  kind: "user",
  userId: 7,
  orgId,
  sysRole: "sys_employee",
});
const admin = (orgId: number): AuthorizerPrincipal => ({
  kind: "user",
  userId: 9,
  orgId,
  sysRole: "sys_admin",
});

async function harness(db: Db): Promise<Harness> {
  const org = await sql<{ id: string }>`
    insert into organizations (public_id, name) values (${createId()}, 'Acme') returning id
  `.execute(db);
  const orgId = Number(org.rows[0]?.id);
  const namespaces = await sql<{ id: string }>`
    insert into namespaces (public_id, org_id, name)
    values (${createId()}, ${orgId}, 'alpha'), (${createId()}, ${orgId}, 'beta'),
           (${createId()}, ${orgId}, 'gamma')
    returning id
  `.execute(db);
  const nsA = Number(namespaces.rows[0]?.id);
  const nsB = Number(namespaces.rows[1]?.id);
  const nsC = Number(namespaces.rows[2]?.id);
  const publicIds = new Map<string, number>([
    ["alpha", nsA],
    ["beta", nsB],
    ["gamma", nsC],
  ]);

  const service = new CatalogService({ db, repository: new PostgresCatalogRepository(db) });
  let principal = user(orgId);
  /** user: read alpha/beta, write beta only; gamma unreachable. sys_admin: all. */
  const allowed = (input: { action: string; resourceId: number }): boolean => {
    if (principal.sysRole === "sys_admin") {
      return true;
    }
    if (input.resourceId !== nsA && input.resourceId !== nsB) {
      return false;
    }
    return input.action === "read" || input.resourceId === nsB;
  };

  const app = createServer({
    service: "catalog-routes-test",
    host: "127.0.0.1",
    port: 0,
    env: "test",
    logLevel: "silent",
  });
  registerCatalogRoutes(app, {
    service,
    authenticator: {
      authenticate: async () => {},
      principalOf: () => principal,
    },
    spaces: {
      resolve: (_orgId, pids) => Promise.resolve(pids.map((p) => publicIds.get(p)).filter((id): id is number => id !== undefined)),
      publicIds: (_orgId, ids) => Promise.resolve(new Map(
        [...publicIds.entries()].filter(([, id]) => ids.includes(id)).map(([p, id]) => [id, p]),
      )),
    },
    authorizer: {
      require: async (input) => {
        if (!allowed(input)) {
          throw new AppError("permission_denied", 403, "permission_denied");
        }
      },
    },
    // Mirrors createSensitivityGate semantics; catalog reads never carry file
    // allow ids, so restricted widening ids stay empty here.
    sensitivity: {
      requireRead: async (input) => {
        if (!allowed({ action: input.sensitivity === "confidential" ? "write" : "read", resourceId: input.namespaceId })) {
          throw new AppError("permission_denied", 403, "permission_denied");
        }
        if (input.sensitivity === "restricted" && principal.sysRole !== "sys_admin") {
          throw new AppError("permission_denied", 403, "restricted_not_allowed");
        }
      },
      readScope: async (input) => {
        if (!allowed({ action: input.action, resourceId: input.namespaceId })) {
          throw new AppError("permission_denied", 403, "permission_denied");
        }
        const levels: SensitivityLevel[] = ["public", "internal"];
        if (allowed({ action: "write", resourceId: input.namespaceId })) {
          levels.push("confidential");
        }
        if (principal.sysRole === "sys_admin") {
          levels.push("restricted");
        }
        return { levels, restrictedAllowIds: [] };
      },
    },
    listReadableNamespaceIds: async (p) =>
      p.sysRole === "sys_admin" ? [nsA, nsB, nsC] : [nsA, nsB],
  });

  return {
    app,
    orgId,
    nsA,
    nsB,
    nsC,
    service,
    setPrincipal: (next) => {
      principal = next;
    },
  };
}

describeDb("catalog routes", () => {
  const db = useTestDb();
  let h: Harness;

  const asset = (overrides: {
    namespaceId: number;
    ownerKey: string;
    sensitivity?: string;
    assetType?: string;
  }) =>
    h.service.registerAsset({
      orgId: h.orgId,
      namespaceId: overrides.namespaceId,
      assetType: (overrides.assetType ?? "document") as never,
      ownerModule: "document",
      ownerKey: overrides.ownerKey,
      displayName: overrides.ownerKey,
      ...(overrides.sensitivity === undefined ? {} : { sensitivity: overrides.sensitivity }),
    });

  const json = async (
    method: "GET" | "PUT",
    url: string,
    body?: unknown,
  ): Promise<{ status: number; body: Record<string, unknown> }> => {
    const response = await h.app.inject({
      method,
      url,
      ...(body === undefined ? {} : { payload: body as Record<string, unknown> }),
    });
    if (response.statusCode >= 500) {
      console.error(`${method} ${url} ->`, response.body);
    }
    return { status: response.statusCode, body: response.json() as Record<string, unknown> };
  };
  const itemsOf = (body: Record<string, unknown>): Array<Record<string, unknown>> =>
    (body.items as Array<Record<string, unknown>> | undefined) ?? [];
  const idsOf = (body: Record<string, unknown>): string[] =>
    itemsOf(body)
      .map((item) => String(item.id))
      .sort();

  beforeEach(async () => {
    h = await harness(db());
    h.setPrincipal(user(h.orgId));
  });

  it("lists only assets from readable namespaces and visible sensitivity levels", async () => {
    const pubA = await asset({ namespaceId: h.nsA, ownerKey: "pub-a", sensitivity: "public" });
    const intA = await asset({ namespaceId: h.nsA, ownerKey: "int-a" });
    const confA = await asset({ namespaceId: h.nsA, ownerKey: "conf-a", sensitivity: "confidential" });
    const resA = await asset({ namespaceId: h.nsA, ownerKey: "res-a", sensitivity: "restricted" });
    const intB = await asset({ namespaceId: h.nsB, ownerKey: "int-b" });
    const confB = await asset({ namespaceId: h.nsB, ownerKey: "conf-b", sensitivity: "confidential" });
    const orgAsset = await asset({ namespaceId: 0, ownerKey: "org-a", assetType: "query_source" });

    const alpha = await json("GET", "/v3/catalog/assets?namespace_id=alpha");
    expect(alpha.status).toBe(200);
    expect(idsOf(alpha.body)).toEqual([pubA.publicId, intA.publicId].sort());

    const beta = await json("GET", "/v3/catalog/assets?namespace_id=beta");
    expect(idsOf(beta.body)).toEqual([intB.publicId, confB.publicId].sort());

    const all = await json("GET", "/v3/catalog/assets");
    expect(idsOf(all.body)).toEqual([pubA.publicId, intA.publicId, intB.publicId, confB.publicId].sort());
    for (const item of itemsOf(all.body)) {
      expect(catalogAssetResponseSchema.safeParse(item).success).toBe(true);
      expect(Object.keys(item)).not.toContain("storage_uri");
    }

    h.setPrincipal(admin(h.orgId));
    const adminAll = await json("GET", "/v3/catalog/assets");
    expect(idsOf(adminAll.body)).toEqual(
      [pubA, intA, confA, resA, intB, confB, orgAsset].map((a) => a.publicId).sort(),
    );
    // org-level asset (namespace_id=0) is admin-only and has no namespace public id
    expect(
      itemsOf(adminAll.body).find((item) => item.id === orgAsset.publicId),
    ).toMatchObject({ namespace_id: null });
  });

  it("rejects unreachable namespaces and invalid queries", async () => {
    expect((await json("GET", "/v3/catalog/assets?namespace_id=gamma")).status).toBe(403);
    expect((await json("GET", "/v3/catalog/assets?namespace_id=nope")).status).toBe(404);
    expect((await json("GET", "/v3/catalog/assets?type=banana")).status).toBe(400);
    expect((await json("GET", "/v3/catalog/assets?limit=0")).status).toBe(400);
  });

  it("gates single-asset reads on namespace and sensitivity", async () => {
    const pubA = await asset({ namespaceId: h.nsA, ownerKey: "g-pub", sensitivity: "public" });
    const confA = await asset({ namespaceId: h.nsA, ownerKey: "g-conf", sensitivity: "confidential" });
    const resA = await asset({ namespaceId: h.nsA, ownerKey: "g-res", sensitivity: "restricted" });
    const orgAsset = await asset({ namespaceId: 0, ownerKey: "g-org", assetType: "query_source" });

    expect((await json("GET", `/v3/catalog/assets/${pubA.publicId}`)).status).toBe(200);
    expect((await json("GET", `/v3/catalog/assets/${confA.publicId}`)).status).toBe(404);
    expect((await json("GET", `/v3/catalog/assets/${resA.publicId}`)).status).toBe(404);
    expect((await json("GET", `/v3/catalog/assets/${orgAsset.publicId}`)).status).toBe(404);
    expect((await json("GET", "/v3/catalog/assets/missing-id")).status).toBe(404);

    h.setPrincipal(admin(h.orgId));
    expect((await json("GET", `/v3/catalog/assets/${resA.publicId}`)).status).toBe(200);
    const orgRead = await json("GET", `/v3/catalog/assets/${orgAsset.publicId}`);
    expect(orgRead.status).toBe(200);
    expect(orgRead.body.namespace_id).toBeNull();
  });

  it("traces lineage without leaking unreadable or elevated-sensitivity assets", async () => {
    const pubA = await asset({ namespaceId: h.nsA, ownerKey: "ln-pub", sensitivity: "public" });
    const confA = await asset({ namespaceId: h.nsA, ownerKey: "ln-conf", sensitivity: "confidential" });
    const resA = await asset({ namespaceId: h.nsA, ownerKey: "ln-res", sensitivity: "restricted" });
    const intB = await asset({ namespaceId: h.nsB, ownerKey: "ln-int" });
    const secret = await asset({ namespaceId: h.nsC, ownerKey: "ln-secret" });
    await h.service.recordLineage({ orgId: h.orgId, namespaceId: h.nsA, fromAssetId: pubA.id, toAssetId: confA.id, relation: "derived_from" });
    await h.service.recordLineage({ orgId: h.orgId, namespaceId: h.nsA, fromAssetId: pubA.id, toAssetId: intB.id, relation: "extracted_from" });
    await h.service.recordLineage({ orgId: h.orgId, namespaceId: h.nsA, fromAssetId: confA.id, toAssetId: resA.id, relation: "references" });
    await h.service.recordLineage({ orgId: h.orgId, namespaceId: h.nsA, fromAssetId: resA.id, toAssetId: secret.id, relation: "references" });

    const view = await json("GET", `/v3/catalog/assets/${pubA.publicId}/lineage`);
    expect(view.status).toBe(200);
    expect(catalogLineageResponseSchema.safeParse(view.body).success).toBe(true);
    const nodeIds = (view.body.nodes as Array<Record<string, unknown>>).map((n) => String(n.id));
    expect(nodeIds.sort()).toEqual([pubA.publicId, intB.publicId].sort());
    // confidential/restricted neighbours and foreign-namespace nodes never appear
    expect(nodeIds).not.toContain(confA.publicId);
    expect(nodeIds).not.toContain(resA.publicId);
    expect(nodeIds).not.toContain(secret.publicId);
    const edges = view.body.edges as Array<Record<string, unknown>>;
    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatchObject({
      from_asset_id: pubA.publicId,
      to_asset_id: intB.publicId,
      relation: "extracted_from",
    });
    expect(JSON.stringify(view.body)).not.toContain("storage_uri");
    expect(JSON.stringify(view.body)).not.toContain("ln-conf");

    // unreadable root: confidential asset for a non-writer
    expect((await json("GET", `/v3/catalog/assets/${confA.publicId}/lineage`)).status).toBe(404);

    h.setPrincipal(admin(h.orgId));
    const adminView = await json("GET", `/v3/catalog/assets/${pubA.publicId}/lineage`);
    const adminNodeIds = (adminView.body.nodes as Array<Record<string, unknown>>).map((n) =>
      String(n.id),
    );
    for (const publicId of [pubA.publicId, confA.publicId, resA.publicId, intB.publicId, secret.publicId]) {
      expect(adminNodeIds).toContain(publicId);
    }
  });

  it("restricts org retention policies to sys_admin", async () => {
    const body = { data_class: "document", retain_days: 30, delete_mode: "soft_then_purge" };
    expect((await json("PUT", "/v3/org/retention-policies", body)).status).toBe(403);
    expect((await json("GET", "/v3/org/retention-policies")).status).toBe(403);

    h.setPrincipal(admin(h.orgId));
    const updated = await json("PUT", "/v3/org/retention-policies", body);
    expect(updated.status).toBe(200);
    expect(updated.body).toEqual({
      data_class: "document",
      retain_days: 30,
      delete_mode: "soft_then_purge",
      source: "organization",
    });
    const list = await json("GET", "/v3/org/retention-policies");
    expect(list.status).toBe(200);
    expect(itemsOf(list.body)).toHaveLength(DATA_CLASSES.length);
    for (const item of itemsOf(list.body)) {
      expect(retentionPolicyResponseSchema.safeParse(item).success).toBe(true);
    }
    expect(itemsOf(list.body).find((item) => item.data_class === "document"))
      .toMatchObject({ retain_days: 30, source: "organization" });
    expect((await json("PUT", "/v3/org/retention-policies", { ...body, retain_days: 0 })).status).toBe(400);
    expect(
      (await json("PUT", "/v3/org/retention-policies", { ...body, delete_mode: "hard_delete" })).status,
    ).toBe(400);
  });

  it("requires namespace write for retention policy reads and overrides", async () => {
    expect((await json("GET", "/v3/namespaces/alpha/retention-policies")).status).toBe(403);
    expect(
      (await json("PUT", "/v3/namespaces/alpha/retention-policies", {
        data_class: "document",
        retain_days: 15,
        delete_mode: "soft_then_purge",
      })).status,
    ).toBe(403);
    expect((await json("GET", "/v3/namespaces/nope/retention-policies")).status).toBe(404);

    const list = await json("GET", "/v3/namespaces/beta/retention-policies");
    expect(list.status).toBe(200);
    expect(itemsOf(list.body)).toHaveLength(DATA_CLASSES.length);

    const created = await json("PUT", "/v3/namespaces/beta/retention-policies", {
      data_class: "query_record",
      retain_days: 7,
      delete_mode: "tombstone_only",
    });
    expect(created.status).toBe(200);
    expect(created.body).toEqual({
      data_class: "query_record",
      retain_days: 7,
      delete_mode: "tombstone_only",
      source: "namespace",
    });
    const after = await json("GET", "/v3/namespaces/beta/retention-policies");
    expect(itemsOf(after.body).find((item) => item.data_class === "query_record"))
      .toMatchObject({ retain_days: 7, source: "namespace" });
    expect(
      (await json("PUT", "/v3/namespaces/beta/retention-policies", {
        data_class: "not_a_class",
        retain_days: 7,
        delete_mode: "tombstone_only",
      })).status,
    ).toBe(400);
  });

  it("keeps pagination limits", async () => {
    for (let i = 0; i < 3; i += 1) {
      await asset({ namespaceId: h.nsB, ownerKey: `pg-${i}`, sensitivity: "public" });
    }
    const page = await json("GET", "/v3/catalog/assets?namespace_id=beta&limit=2&offset=0");
    expect(page.status).toBe(200);
    expect(page.body.items).toHaveLength(2);
    const next = await json("GET", "/v3/catalog/assets?namespace_id=beta&limit=2&offset=2");
    expect(next.body.items).toHaveLength(1);
  });
});

describe("authorizerSensitivityGate fallback", () => {
  const nsA = 11;
  const nsB = 12;
  const gate = authorizerSensitivityGate({
    require: async (input) => {
      const writable = input.resourceId === nsB;
      const readable = input.resourceId === nsA || writable || input.principal.sysRole === "sys_admin";
      const ok = input.action === "write" ? writable : readable;
      if (!ok) {
        throw new AppError("permission_denied", 403, "permission_denied");
      }
    },
  });

  it("computes readScope levels equivalent to the permission-backed gate", async () => {
    const readonly = await gate.readScope({
      principal: user(1),
      namespaceId: nsA,
      action: "read",
    });
    expect(readonly.levels).toEqual(["public", "internal"]);
    expect(readonly.restrictedAllowIds).toEqual([]);

    const writable = await gate.readScope({
      principal: user(1),
      namespaceId: nsB,
      action: "read",
    });
    expect(writable.levels).toEqual(["public", "internal", "confidential"]);

    const adminScope = await gate.readScope({
      principal: admin(1),
      namespaceId: nsA,
      action: "read",
    });
    // Matches createSensitivityGate: sys_admin widens restricted, not
    // confidential (confidential still needs Namespace write).
    expect(adminScope.levels).toEqual(["public", "internal", "restricted"]);
  });

  it("gates requireRead the same way and fails closed for restricted", async () => {
    await expect(
      gate.requireRead({
        principal: user(1),
        namespaceId: nsA,
        sensitivity: "confidential",
        resourceType: "space",
      }),
    ).rejects.toMatchObject({ code: "permission_denied" });
    await gate.requireRead({
      principal: user(1),
      namespaceId: nsB,
      sensitivity: "confidential",
      resourceType: "space",
    });
    await expect(
      gate.requireRead({
        principal: user(1),
        namespaceId: nsB,
        sensitivity: "restricted",
        resourceType: "space",
      }),
    ).rejects.toMatchObject({ code: "permission_denied" });
    await gate.requireRead({
      principal: admin(1),
      namespaceId: nsA,
      sensitivity: "restricted",
      resourceType: "space",
    });
  });
});
