import { describe, expect, it } from "vitest";
import { PostgresQueryCompiler, createQueryId } from "kysely";
import type {
  PermissionRepository,
  PermissionTrx,
  ResourceAclState,
  ResourceAclTarget,
} from "../src/application/ports.js";
import { ResourceAclService } from "../src/application/resource-acl-service.js";
import { SpaceAclService } from "../src/application/space-acl-service.js";
import type { PermissionService } from "../src/application/permission-service.js";

interface Compiled {
  sql: string;
  parameters: readonly unknown[];
}

function fakeTrx(queries: Compiled[]) {
  return {
    getExecutor() {
      return this;
    },
    withPlugins() {
      return this;
    },
    transformQuery(node: unknown) {
      return node;
    },
    compileQuery(node: Parameters<PostgresQueryCompiler["compileQuery"]>[0]) {
      return new PostgresQueryCompiler().compileQuery(node, createQueryId());
    },
    executeQuery: async (compiled: Compiled) => {
      queries.push(compiled);
      return { rows: [], numAffectedRows: 0n };
    },
  };
}

describe("ACL audit instrumentation", () => {
  it("writes the namespace ACL audit row inside the repository transaction", async () => {
    const queries: Compiled[] = [];
    const calls: string[] = [];
    const state: {
      scope: "company" | "custom";
      managerUserIds: number[];
      viewerUserIds: number[];
    } = { scope: "custom", managerUserIds: [1], viewerUserIds: [] };
    const repo: PermissionRepository = {
      runInTransaction: async <T>(fn: (repo: PermissionRepository, trx: PermissionTrx) => Promise<T>): Promise<T> => {
        calls.push("tx:start");
        const result = await fn(repo, fakeTrx(queries) as never);
        calls.push("tx:end");
        return result;
      },
      getSpaceScope: async () => state.scope,
      listSpaceUserRoles: async () => [
        ...state.managerUserIds.map((userId) => ({ userId, roleName: "manager" })),
        ...state.viewerUserIds.map((userId) => ({ userId, roleName: "viewer" })),
      ],
      setSpaceAccess: async (
        _orgId: number,
        _namespaceId: number,
        access: {
          scope: "company" | "custom";
          managerUserIds: number[];
          viewerUserIds: number[];
        },
      ) => {
        calls.push("write");
        state.scope = access.scope;
        state.managerUserIds = access.managerUserIds;
        state.viewerUserIds = access.viewerUserIds;
      },
    } as unknown as PermissionRepository;
    const permission = {
      reachableNamespaceIds: async () => [3],
      check: async () => ({ allowed: true, reason: "role:owner" }),
    } as unknown as PermissionService;
    const service = new SpaceAclService(permission, repo);

    const result = await service.write({
      orgId: 7,
      namespaceId: 3,
      actor: { kind: "user", userId: 2 },
      scope: "company",
      managerUserIds: [2],
      viewerUserIds: [4],
    });

    expect(result).toEqual({ scope: "company", managerUserIds: [2], viewerUserIds: [4] });
    expect(calls).toEqual(["tx:start", "write", "tx:end"]);
    const audit = queries.find((query) => query.sql.includes("insert into audit_logs"));
    expect(audit).toBeDefined();
    expect(audit?.parameters).toContain("namespace.acl.updated");
    expect(audit?.parameters).toContain("namespace");
    expect(JSON.stringify(audit?.parameters)).toContain("role:owner");
  });

  it("writes the resource ACL audit row inside the repository transaction", async () => {
    const queries: Compiled[] = [];
    const calls: string[] = [];
    let state: ResourceAclState = { allows: [], bans: [] };
    const repo: PermissionRepository = {
      runInTransaction: async <T>(fn: (repo: PermissionRepository, trx: PermissionTrx) => Promise<T>): Promise<T> => {
        calls.push("tx:start");
        const result = await fn(repo, fakeTrx(queries) as never);
        calls.push("tx:end");
        return result;
      },
      getSpaceScope: async () => "custom",
      listResourceAcl: async () => state,
      replaceResourceBans: async (
        input: ResourceAclTarget & { actorId: number; bans: number[] },
      ) => {
        calls.push("write");
        state = { allows: state.allows.filter((id) => !input.bans.includes(id)), bans: input.bans };
      },
    } as unknown as PermissionRepository;
    const service = new ResourceAclService(repo);

    const result = await service.replaceBans({
      orgId: 7,
      namespaceId: 3,
      resourceType: "document",
      resourceId: 9,
      actorId: 2,
      bans: [4, 5],
    });

    expect(result.bans).toEqual([4, 5]);
    expect(calls).toEqual(["tx:start", "write", "tx:end"]);
    const audit = queries.find((query) => query.sql.includes("insert into audit_logs"));
    expect(audit).toBeDefined();
    expect(audit?.parameters).toContain("resource.acl.updated");
    expect(audit?.parameters).toContain("document");
    expect(JSON.stringify(audit?.parameters)).toContain("[4,5]");
  });
});
