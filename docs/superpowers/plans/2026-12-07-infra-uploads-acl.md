# 通用上传 + 资源级 ACL 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 补齐 V3 的通用上传接口与文档资源级 ACL 管理接口，并在前端注册对应 legacy 命令，消除已开放页面的“该功能在 V3 暂未开放”报错。

**Architecture:** 上传落在 `packages/modules/document/`（复用对象存储、认证、space 解析与迁移目录），新增 `uploads` 账本表；ACL 管理落在 `permission` 的 `ResourceAclService`，HTTP 路由挂在 `document`，身份用成员 public_id、内部用 user id。前端在 `api/v3/domains/` 注册命令映射。

**Tech Stack:** TypeScript、Fastify、Kysely、PostgreSQL、Vitest、React、pnpm + turbo。

**Spec:** `docs/superpowers/specs/2026-12-07-infra-uploads-acl-design.md`

## Global Constraints

- 依赖方向：`interfaces → application → domain`；`document` 不 import `permission` / `tenancy`，只依赖结构接口。
- 新表必须带 `org_id`、`space_id`，并建 `(space_id, status)` 索引。
- 迁移只增不改，放 `database/migrations/`，文件名 `v3.<minor>_<seq>__<action>.sql`。
- 后端只返回/接受成员 public_id，不暴露内部 `users.id`。
- 上传对象公开读，仅靠 12 位 base62 `public_id` 不可猜；不做对象存储清理。
- 500 MiB 附件走现有 Buffer 版 `ObjectStoragePort`，标 `shortcut:`，不扩流式端口。
- 完成门槛：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build` 全过。

## Review Focus

- 以 `kind=image` 上传 `.gif` 或超 5 MiB 文件：返回 400，且对象存储与 `uploads` 表都不留记录。
- 读取不存在或已删除的 `public_id`：返回 404，不是 500。
- ban 一个已有显式 allow 的成员：allow 被 deny 覆盖，不撞 `uk_resource_acl`。
- 带 `space_id` 上传但没有该空间 `write`：返回 403，不是把对象挂到无权限空间。
- 一次请求带多个文件或字段超限：返回 400/413，不产生半条记录。

---

## File Structure

- `database/migrations/v3.0_0018__create_uploads.sql`：新表与索引。
- `packages/modules/document/src/domain/upload.ts`：上传类型、扩展名/大小规则、storage key。
- `packages/modules/document/src/application/ports.ts`：追加 `UploadRepository`。
- `packages/modules/document/src/infrastructure/postgres-upload.repository.ts`：Kysely 读写。
- `packages/modules/document/src/application/upload-service.ts`：上传用例。
- `packages/modules/document/src/interfaces/upload.routes.ts`：上传 HTTP。
- `packages/modules/permission/src/application/resource-acl-service.ts`：资源 ACL 管理。
- `packages/modules/permission/src/application/ports.ts`：追加 ACL 查询/替换。
- `packages/modules/permission/src/infrastructure/postgres-permission.repository.ts`：实现上述方法。
- `packages/modules/tenancy/src/member-directory.ts`：public_id ↔ user id 目录。
- `packages/modules/document/src/interfaces/acl.routes.ts`：文档 ACL HTTP。
- `packages/modules/document/src/module.ts`、`packages/modules/document/src/index.ts`、`packages/modules/permission/src/module.ts`、`packages/modules/permission/src/index.ts`、`packages/modules/tenancy/src/index.ts`、`backend/corekg/src/modules.ts`：装配与导出。
- `frontend/web/src/api/v3/domains/uploads.ts`、`frontend/web/src/api/v3/domains/docs.ts`、`frontend/web/src/api/v3/index.ts`：命令映射。
- `deployment/env/env.example`、`deployment/env/README.md`、`deployment/env/docker-compose.yml`、`deployment/build/nginx.conf`：部署配置。

---

### Task 1: 上传表、规则、仓储与上传服务

**Files:**
- Create: `database/migrations/v3.0_0018__create_uploads.sql`
- Create: `packages/modules/document/src/domain/upload.ts`
- Modify: `packages/modules/document/src/application/ports.ts`
- Create: `packages/modules/document/src/infrastructure/postgres-upload.repository.ts`
- Create: `packages/modules/document/src/application/upload-service.ts`
- Test: `packages/modules/document/tests/upload-service.test.ts`

**Interfaces:**
- Produces: `UploadKind = "image" | "attachment" | "avatar" | "logo"`
- Produces: `UploadRecord { id, publicId, orgId, spaceId, kind, purpose, filename, mimeType, size, storageUri, createdBy }`
- Produces: `assertUploadAllowed(input: { kind: UploadKind; fileName: string; size: number }): void`
- Produces: `uploadStorageKey(input: { orgId: number; kind: UploadKind; publicId: string; fileName: string }): string`
- Produces: `UploadRepository` with `insert(trx, input)`, `findByPublicId(publicId)`, `getByPublicId(orgId, publicId)`, `markDeleted(trx, id, actorId)`.
- Produces: `UploadService.create(input)`, `.content(publicId): Promise<{ body: Buffer; mimeType: string; filename: string }>`, `.getByPublicId(orgId, publicId)`, `.remove(orgId, publicId, actorId)`.

- [ ] **Step 1: Write the failing service test**

```ts
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, destroyDb, runMigrations, type Db } from "@corekg/framework";
import { LocalObjectStorage } from "@corekg/integrations";
import { UploadService } from "../src/application/upload-service.js";
import { PostgresUploadRepository } from "../src/infrastructure/postgres-upload.repository.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `uploadsvc_${randomBytes(4).toString("hex")}`;
const root = join(import.meta.dirname, "../../../..");

describe.skipIf(!url)("upload service", () => {
  let db: Db;
  let dir: string;
  let service: UploadService;
  let orgId: number;

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);
    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(root, "database/migrations"));
    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${randomBytes(6).toString("hex")}, 'Acme')
      returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    dir = await mkdtemp(join(tmpdir(), "uploadsvc-"));
    service = new UploadService({
      db,
      storage: new LocalObjectStorage(dir),
      repository: new PostgresUploadRepository(db),
    });
  });

  afterAll(async () => {
    await destroyDb(db);
    await rm(dir, { recursive: true, force: true });
  });

  it("stores an image and returns its bytes", async () => {
    const record = await service.create({
      orgId, spaceId: 0, actorId: 1, kind: "image", purpose: "yg-chat",
      fileName: "a.png", mimeType: "image/png", body: Buffer.from("png"),
    });
    expect(record.publicId).toMatch(/^[0-9A-Za-z]{12}$/);
    const content = await service.content(record.publicId);
    expect(content.body.toString()).toBe("png");
    expect(content.mimeType).toBe("image/png");
  });

  it("rejects a disallowed extension without writing a row", async () => {
    await expect(service.create({
      orgId, spaceId: 0, actorId: 1, kind: "image", purpose: "",
      fileName: "a.gif", mimeType: "image/gif", body: Buffer.from("gif"),
    })).rejects.toMatchObject({ status: 400 });
  });

  it("rejects an oversized image without writing a row", async () => {
    await expect(service.create({
      orgId, spaceId: 0, actorId: 1, kind: "image", purpose: "",
      fileName: "a.png", mimeType: "image/png", body: Buffer.alloc(5 * 1024 * 1024 + 1),
    })).rejects.toMatchObject({ status: 400 });
  });

  it("returns 404 after removal", async () => {
    const record = await service.create({
      orgId, spaceId: 0, actorId: 1, kind: "attachment", purpose: "",
      fileName: "a.pdf", mimeType: "application/pdf", body: Buffer.from("pdf"),
    });
    await service.remove(orgId, record.publicId, 1);
    await expect(service.content(record.publicId)).rejects.toMatchObject({ status: 404 });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @corekg/document exec vitest run tests/upload-service.test.ts`
Expected: FAIL，模块 `upload-service.js` / `postgres-upload.repository.js` 不存在。

- [ ] **Step 3: Add migration**

`database/migrations/v3.0_0018__create_uploads.sql`：

```sql
CREATE TABLE uploads (
  id bigserial PRIMARY KEY,
  public_id varchar(16) NOT NULL,
  org_id bigint NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  space_id bigint NOT NULL DEFAULT 0,
  kind varchar(16) NOT NULL DEFAULT 'attachment',
  purpose varchar(64) NOT NULL DEFAULT '',
  filename varchar(512) NOT NULL,
  mime_type varchar(255) NOT NULL,
  size bigint NOT NULL,
  content_hash varchar(64) NOT NULL,
  storage_uri text NOT NULL,
  status varchar(16) NOT NULL DEFAULT 'active',
  created_by bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_uploads_kind CHECK (kind IN ('image', 'attachment', 'avatar', 'logo')),
  CONSTRAINT ck_uploads_status CHECK (status IN ('active', 'deleted'))
);
CREATE UNIQUE INDEX uk_uploads_public_id ON uploads(public_id);
CREATE INDEX idx_uploads_space_status ON uploads(space_id, status);
CREATE INDEX idx_uploads_creator ON uploads(org_id, created_by);
```

- [ ] **Step 4: Add domain rules**

`domain/upload.ts`：导出上面的类型；`UPLOAD_RULES` 中 `image/avatar/logo` 只允许 `.jpg .jpeg .png`、5 MiB，`attachment` 允许 `.pdf .txt .doc .docx .ofd .ppt .pptx .md .log .json .csv .png .jpg .jpeg .mp4 .mov`、500 MiB。`assertUploadAllowed` 用 `extname(fileName).toLowerCase()` 与 `size` 判断，抛 `new AppError("invalid_argument", 400, "file_type_not_allowed" | "file_too_large")`。`uploadStorageKey` 返回 `org/${orgId}/uploads/${kind}/${publicId}${ext}`。

- [ ] **Step 5: Add repository**

在 `application/ports.ts` 追加 `UploadRepository`（方法见 Interfaces），`application/upload-service.ts` import `UploadRecord` from `../domain/upload.js`。`PostgresUploadRepository`：
- `insert`：`insert into uploads (...) values (...) returning *`，把 `bigint` 列转 `Number`。
- `findByPublicId` / `getByPublicId`：`where public_id = ... and status = 'active'`，后者加 `org_id = ...`。
- `markDeleted`：`update uploads set status = 'deleted' where id = ...`。

- [ ] **Step 6: Add service**

`UploadService`：
- `create`：先 `assertUploadAllowed`；`publicId = createId()`；`sha256` 用 `node:crypto`；`storage.put({ key: uploadStorageKey(...), body, contentType: mimeType })`；`withTransaction` 内 `repository.insert` 并 `writeAuditLog(trx, { orgId, spaceId, actorId, action: "upload.created", resourceType: "upload" })`。
- `content`：`findByPublicId`，缺失抛 `new AppError("not_found", 404, "upload_not_found")`；返回 `{ body: await storage.get(storage.keyOf(record.storageUri)), mimeType: record.mimeType, filename: record.filename }`。
- `getByPublicId`：直接转仓储。
- `remove`：`getByPublicId` 缺失抛 404；`withTransaction` 内 `markDeleted` + `writeAuditLog(..., action: "upload.deleted")`。

- [ ] **Step 7: Run test to verify it passes**

Run: `pnpm --filter @corekg/document exec vitest run tests/upload-service.test.ts`
Expected: PASS（有 `TEST_DATABASE_URL` 时；否则 suite skipped）。

- [ ] **Step 8: Commit**

```bash
git add database/migrations/v3.0_0018__create_uploads.sql packages/modules/document
git commit -m "feat(document): add upload ledger and service"
```

---

### Task 2: 上传 HTTP 路由与装配

**Files:**
- Create: `packages/modules/document/src/interfaces/upload.routes.ts`
- Modify: `packages/modules/document/src/module.ts`
- Modify: `packages/modules/document/src/index.ts`
- Modify: `deployment/env/env.example`
- Modify: `deployment/env/README.md`
- Modify: `deployment/env/docker-compose.yml`
- Modify: `deployment/build/nginx.conf`
- Test: `packages/modules/document/tests/upload-api.test.ts`

**Interfaces:**
- Consumes: `UploadService`、`DocumentAuthenticator`、`SpaceDirectoryLike`、`AuthorizerLike`。
- Produces: `registerUploadRoutes(app, deps: UploadRouteDeps)`。
- Produces: `UploadRouteDeps { service; authenticator; spaces; authorizer; publicBaseUrl?: string }`。
- Produces: `createDocumentModule` 始终注册上传路由；`PUBLIC_BASE_URL` 从 `env` 读取。

- [ ] **Step 1: Write the failing API test**

`packages/modules/document/tests/upload-api.test.ts`：沿用 `document-api.test.ts` 的建库/建空间/建 owner 绑定方式，`createServer` + `createDocumentModule`，注入 `LocalObjectStorage` 和真实 `createAuthorizer`。断言：
- `POST /v3/uploads` 带 `{ kind: 'image' }` 与 1×1 PNG → 200，`body.url` 以 `/v3/uploads/` 结尾 `/content`，`body.id` 12 位。
- `GET /v3/uploads/:id/content` 无 Authorization → 200，字节一致。
- `POST /v3/uploads` 带 `.gif` 图片 → 400。
- 带 `space_id`（public id）但 authorizer 拒绝 → 403。
- `DELETE` 非创建者且组织级 → 403；创建者 → 204 后 content 404。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @corekg/document exec vitest run tests/upload-api.test.ts`
Expected: FAIL，路由 404。

- [ ] **Step 3: Implement routes**

`upload.routes.ts`：

```ts
export interface UploadRouteDeps {
  service: UploadService;
  authenticator: DocumentAuthenticator;
  spaces: SpaceDirectoryLike;
  authorizer: AuthorizerLike;
  publicBaseUrl?: string;
}
```

- `POST /v3/uploads`（`preHandler: authenticate`）：用 `request.parts()` 读完 `file` 与 `fields`；`kind = isUploadKind(fields.kind) ? fields.kind : "attachment"`；带 `fields.space_id` 时 `spaces.resolve` 并要求 `authorizer.require({ action: "write", resourceType: "space", resourceId: spaceId, spaceId })`，否则 `spaceId = 0`；调用 `service.create`；`base = deps.publicBaseUrl ?? \`${request.protocol}://${request.host}\``；返回 `{ id: record.publicId, url: \`${base}/v3/uploads/${record.publicId}/content\`, filename, size }`。
- `GET /v3/uploads/:id/content`（无鉴权）：`content = await service.content(id)`；`reply.header("Cache-Control", "private, max-age=300").header("Content-Disposition", \`inline; filename="${record.filename}"\`)`，`return reply.type(content.mimeType).send(content.body)`。需要 service 同时返回 filename，或在 route 里先 `service.getByPublicId`？公开路由没有 org；让 `content` 返回 `{ body, mimeType, filename }`。
- `DELETE /v3/uploads/:id`（`preHandler: authenticate`）：`record = await service.getByPublicId(orgId, id)`，缺失 404；`record.createdBy !== principal.userId` 时，`spaceId === 0` 只允许 `sysRole === "sys_admin"`，否则 `authorizer.require` 空间 `write`；`await service.remove(...)`；返回 204。

- [ ] **Step 4: Wire module and deployment**

`module.ts`：`registerUploadRoutes(app, { service: new UploadService({ db, storage: deps.storage, repository: new PostgresUploadRepository(db) }), authenticator, spaces, authorizer, ...(publicBaseUrl === undefined ? {} : { publicBaseUrl }) })`。

`index.ts`：导出 `UploadService`、`registerUploadRoutes`、`UploadRouteDeps`、`UploadRecord`、`UploadKind`。

`deployment/env/env.example`：在存储段后加 `# 公开上传 URL 前缀；部署必填，本地留空用请求 host` 与 `PUBLIC_BASE_URL=`。`README.md` 变量表加一行。compose 的 `x-http-env` 加 `PUBLIC_BASE_URL: ${PUBLIC_BASE_URL:-}`。

`deployment/build/nginx.conf`：在 `server` 块加 `client_max_body_size 1024m;`。

- [ ] **Step 5: Run test to verify it passes**

Run: `pnpm --filter @corekg/document exec vitest run tests/upload-api.test.ts`
Expected: PASS。

- [ ] **Step 6: Commit**

```bash
git add packages/modules/document deployment
git commit -m "feat(document): expose upload routes"
```

---

### Task 3: 前端上传命令映射

**Files:**
- Create: `frontend/web/src/api/v3/domains/uploads.ts`
- Modify: `frontend/web/src/api/v3/index.ts`
- Test: `frontend/web/tests/legacy-uploads.test.ts`

**Interfaces:**
- Consumes: `uploadWithProgress`、`publicIdOf`、`idOf`。
- Produces: `uploadCommands` 注册 `chat.UploadImage`、`chat.UploadAttachment`、`account.UploadCustomerImage`、`account.UploadOrganizeLogo`、`account.UploadWebSiteLogo`。

- [ ] **Step 1: Write the failing test**

`legacy-uploads.test.ts`：用最小 XHR stub（记录 `open`、`setRequestHeader`、`send` 的 FormData，`onload` 写回 `{ status: 200, responseText: JSON.stringify({ id: 'abc', url: '/v3/uploads/abc/content', filename: 'a.png', size: 3 }) }`），用 `upload` 而不是 `send` 触发命令（`upload` 负责把对象转成 FormData）：`upload('chat.UploadImage', { file: new File(['png'], 'a.png', { type: 'image/png' }), purpose: 'yg-chat' })`，断言：
- `form.get('kind') === 'image'`、`form.get('purpose') === 'yg-chat'`、`form.get('file')` 是 File。
- 返回 `{ id: 'abc', url: '/v3/uploads/abc/content' }`。
- `forest.GetResourcePerm` 不在这个文件里测。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @corekg/web exec vitest run tests/legacy-uploads.test.ts`
Expected: FAIL，`UnsupportedCommandError`。

- [ ] **Step 3: Implement mapping**

`uploads.ts`：

```ts
import { uploadWithProgress } from '../client'
import { publicIdOf } from '../legacy-ids'

type Kind = 'image' | 'attachment' | 'avatar' | 'logo'

/** FormData values are strings; keep numeric legacy aliases reversible. */
function spaceRef(value: FormDataEntryValue | null): string | undefined {
  if (typeof value !== 'string' || value === '') return undefined
  const asNumber = Number(value)
  return Number.isFinite(asNumber) ? publicIdOf(asNumber) : value
}

const upload = (kind: Kind) => async (form: FormData, config?: any) => {
  const file = form.get('file')
  if (!(file instanceof File)) throw new Error('file is required')
  const out = new FormData()
  out.append('kind', kind)
  const purpose = form.get('purpose')
  if (typeof purpose === 'string' && purpose) out.append('purpose', purpose)
  const space = spaceRef(form.get('space_id') ?? form.get('forest_id'))
  if (space !== undefined) out.append('space_id', space)
  out.append('file', file)
  return uploadWithProgress<{ id: string; url: string; filename: string; size: number }>(
    '/v3/uploads', out, config?.onUploadProgress,
  )
}

export const uploadCommands = {
  'chat.UploadImage': upload('image'),
  'chat.UploadAttachment': upload('attachment'),
  'account.UploadCustomerImage': upload('avatar'),
  'account.UploadOrganizeLogo': upload('logo'),
  'account.UploadWebSiteLogo': upload('logo'),
}
```

`api/v3/index.ts`：import 并展开 `uploadCommands`。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @corekg/web exec vitest run tests/legacy-uploads.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add frontend/web/src/api/v3 frontend/web/tests/legacy-uploads.test.ts
git commit -m "feat(web): map upload commands to v3 uploads"
```

---

### Task 4: 资源 ACL 服务与仓储

**Files:**
- Create: `packages/modules/permission/src/application/resource-acl-service.ts`
- Modify: `packages/modules/permission/src/application/ports.ts`
- Modify: `packages/modules/permission/src/infrastructure/postgres-permission.repository.ts`
- Modify: `packages/modules/permission/src/module.ts`
- Modify: `packages/modules/permission/src/index.ts`
- Test: `packages/modules/permission/tests/resource-acl.test.ts`

**Interfaces:**
- Consumes: `PermissionRepository.getSpaceScope`、`createId`。
- Produces: `ResourceAclState { bans: Id[]; allows: Id[] }`
- Produces: `ResourceAclTarget { orgId; spaceId; resourceType: ResourceType; resourceId: Id }`
- Produces: `PermissionRepository.listResourceAcl(query: ResourceAclTarget): Promise<ResourceAclState>`
- Produces: `PermissionRepository.replaceResourceBans(input: ResourceAclTarget & { actorId: Id; bans: Id[] }): Promise<void>`
- Produces: `ResourceAclService.read(target)`、`.replaceBans(input)`
- Produces: `createResourceAclService(db: Db): ResourceAclService`

- [ ] **Step 1: Write the failing test**

`resource-acl.test.ts`：用 `describeDb`/`useTestDb`，fixture 建 org、workspace、space、两个 user，`PermissionService.seed()`。断言：
- `replaceBans` 后 `read` 的 `bans` 含目标 user，`scope` 与 space 一致。
- 先给目标 user 写一条 allow，再 `replaceBans` 同 user：不抛错，`bans` 含该 user，`allows` 不含。
- 未 ban 的 allow 仍保留。
- `PermissionService.check` 对被 ban 的 user 返回 `reason === "explicit_deny"`（或既有 deny 语义的 reason）。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @corekg/permission exec vitest run tests/resource-acl.test.ts`
Expected: FAIL，`ResourceAclService` 不存在。

- [ ] **Step 3: Extend ports**

在 `application/ports.ts` 追加 `ResourceAclTarget`、`ResourceAclState` 与两个方法签名；实现类补齐。

- [ ] **Step 4: Implement repository methods**

`listResourceAcl`：查 `resource_acl` 中 `subject_type='user' and action='read'` 且未过期的行，按 `effect` 分到 `bans`/`allows`。

`replaceResourceBans`（复用 `setSpaceAccess` 的事务写法：`this.db.isTransaction` 时直接执行，否则 `this.db.transaction()`）：
1. `delete from resource_acl where ... and action='read' and subject_type='user' and effect='allow' and subject_id = any(bans)`（bans 非空时）。
2. `delete from resource_acl where ... and action='read' and subject_type='user' and effect='deny'`。
3. 逐条 `insert ... (public_id, ..., 'user', subjectId, 'read', 'deny', actorId) on conflict (resource_type, resource_id, subject_type, subject_id, action) do update set effect='deny', created_by=excluded.created_by, expires_at=null`。

- [ ] **Step 5: Implement service and exports**

`ResourceAclService.read`：`Promise.all([repo.getSpaceScope, repo.listResourceAcl])` 返回 `{ scope, ...state }`。`replaceBans`：先 `repo.replaceResourceBans`，再 `this.read(input)`。

`module.ts` 加 `createResourceAclService`；`index.ts` 导出服务与类型。

- [ ] **Step 6: Run test to verify it passes**

Run: `pnpm --filter @corekg/permission exec vitest run tests/resource-acl.test.ts`
Expected: PASS。

- [ ] **Step 7: Commit**

```bash
git add packages/modules/permission
git commit -m "feat(permission): add resource acl management"
```

---

### Task 5: 成员目录、文档 ACL 路由与装配

**Files:**
- Create: `packages/modules/tenancy/src/member-directory.ts`
- Modify: `packages/modules/tenancy/src/index.ts`
- Create: `packages/modules/document/src/interfaces/acl.routes.ts`
- Modify: `packages/modules/document/src/module.ts`
- Modify: `packages/modules/document/src/index.ts`
- Modify: `backend/corekg/src/modules.ts`
- Test: `packages/modules/tenancy/tests/member-directory.test.ts`
- Test: `packages/modules/document/tests/acl-api.test.ts`

**Interfaces:**
- Produces: `MemberDirectory { userIdsByPublicIds(orgId, publicIds): Promise<Map<string, Id>>; publicIdsByUserIds(orgId, userIds): Promise<Map<Id, string>> }`
- Produces: `createMemberDirectory(db: Db): MemberDirectory`
- Produces: `ResourceAclAdminLike`、`MemberDirectoryLike`、`AclRouteDeps`、`registerAclRoutes`
- Consumes: `ResourceAclService`、`DocumentService.getByPublicId`、`AuthorizerLike`。

- [ ] **Step 1: Write the failing tenancy test**

`member-directory.test.ts`：用真实 db 插入 org、user、employee（`public_id` 固定），断言 `userIdsByPublicIds` 与 `publicIdsByUserIds` 双向一致；未知 id 不出现在 Map。

- [ ] **Step 2: Run tenancy test to verify it fails**

Run: `pnpm --filter @corekg/tenancy exec vitest run tests/member-directory.test.ts`
Expected: FAIL，`createMemberDirectory` 不存在。

- [ ] **Step 3: Implement MemberDirectory**

`member-directory.ts` 直接包 `PostgresTenancyRepository` 的两个已有方法；`index.ts` 导出。

- [ ] **Step 4: Write the failing ACL API test**

`acl-api.test.ts`：沿用 document API 测试结构，注入：
- `acl: () => createResourceAclService(db)`（`@corekg/permission` 导出；测试已通过 `seed()` 建角色）
- `members: () => ({ userIdsByPublicIds: async (_, ids) => new Map(ids.map((id) => [id, id === "emp_a" ? memberUserId : -1])), publicIdsByUserIds: async (_, ids) => new Map(ids.map((id) => [id, id === memberUserId ? "emp_a" : "emp_x"])) })`

断言：
- `GET /v3/documents/:id/acl` 返回 `{ scope, bans: string[], allows: string[] }`。
- `PUT` body `{ bans: ["emp_a"] }` 后 `PermissionService.check` 对 `memberUserId` 是 deny。
- `PUT` 未知 `bans: ["nope"]` → 400。
- 非 write 用户 GET → 403。
- 跨组织 document id → 404。

- [ ] **Step 5: Run ACL API test to verify it fails**

Run: `pnpm --filter @corekg/document exec vitest run tests/acl-api.test.ts`
Expected: FAIL，路由 404。

- [ ] **Step 6: Implement ACL routes**

`acl.routes.ts`：
- `GET /v3/documents/:id/acl`：`document = await service.getByPublicId(orgId, id)`；`authorizer.require({ action: "write", resourceType: "document", resourceId: document.id, spaceId: document.spaceId })`；`state = await acl.read({ orgId, spaceId, resourceType: "document", resourceId: document.id })`；`publicIdsByUserIds` 映射 bans/allows 后返回。
- `PUT /v3/documents/:id/acl`：先同样取文档并 `authorize write`；body 校验 `bans` 是字符串数组、去重、≤ 1000，否则 400；`userIdsByPublicIds`，数量不匹配 → 400 `unknown member id`；`acl.replaceBans({ ..., actorId: principal.userId, bans })`；映射返回同 GET。

- [ ] **Step 7: Wire into module and backend**

`DocumentModuleDeps` 加可选 `acl?: ResourceAclAdminLike | ((db: Db) => ResourceAclAdminLike)` 与 `members?: MemberDirectoryLike | ((db: Db) => MemberDirectoryLike)`；两者都存在时 `registerAclRoutes`。

`backend/corekg/src/modules.ts`：`createDocumentModule({... acl: (db) => createResourceAclService(db), members: (db) => createMemberDirectory(db) })`，并 import。

- [ ] **Step 8: Run both tests to verify they pass**

Run: `pnpm --filter @corekg/tenancy exec vitest run tests/member-directory.test.ts`
Expected: PASS。
Run: `pnpm --filter @corekg/document exec vitest run tests/acl-api.test.ts`
Expected: PASS。

- [ ] **Step 9: Commit**

```bash
git add packages/modules/tenancy packages/modules/document backend/corekg/src/modules.ts
git commit -m "feat(document): add document acl routes"
```

---

### Task 6: 前端 ACL 命令映射

**Files:**
- Modify: `frontend/web/src/api/v3/domains/docs.ts`
- Test: `frontend/web/tests/legacy-perm.test.ts`

**Interfaces:**
- Consumes: `rest`、`numericId`、`publicIdOf`、`idOf`。
- Produces: 注册 `forest.GetResourcePerm`、`forest.SetResourcePerm`。

- [ ] **Step 1: Write the failing test**

`legacy-perm.test.ts`：`localStorage.clear()`；预先 `numericId('emp_a')` 得到别名；stub fetch：
- `GET /v3/documents/doc_a/acl` 返回 `{ scope: 'custom', bans: ['emp_a'], allows: [] }`。
- 断言 `send('forest.GetResourcePerm', { resource_id: numericId('doc_a'), resource_type: 'forest_file' })` 的 `access_result.BanList` 等于 `[numericId('emp_a')]`，`ScopeType === 'custom'`。
- `PUT` 请求体断言 `{ bans: ['emp_a'] }`。
- `resource_type: 'forest'` 抛 `UnsupportedCommandError`。

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @corekg/web exec vitest run tests/legacy-perm.test.ts`
Expected: FAIL，`UnsupportedCommandError`。

- [ ] **Step 3: Implement mapping**

在 `docs.ts` 增加两个函数并登记到 `docsCommands`：
- `getResourcePerm`：非 `forest_file` 抛 `UnsupportedCommandError`；`GET /v3/documents/${encodeURIComponent(publicIdOf(idOf(resource_id)))}/acl`；返回 `{ access_result: { BanList: bans.map(numericId), ManagerList: [], ViewerList: allows.map(numericId), ScopeType: scope } }`。
- `setResourcePerm`：同样校验；`PUT` body `{ bans: (ban_list ?? []).map(publicIdOf) }`；返回 `{}`。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @corekg/web exec vitest run tests/legacy-perm.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add frontend/web/src/api/v3/domains/docs.ts frontend/web/tests/legacy-perm.test.ts
git commit -m "feat(web): map resource permission commands"
```

---

### Task 7: 全量验证

- [ ] **Step 1: Run the four gates**

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Expected: 全部通过，无新增 warning/error。

- [ ] **Step 2: Commit any formatting fallout**

```bash
git add -A
git commit -m "chore: format uploads and acl changes"
```

只在 gate 有自动修复产物时提交；否则跳过。

---

## Self-Review Notes

- 上传、ACL、前端映射、部署配置均有对应任务；spec 的“非目标”未实现（Markdown 转换、对象清理、资源 write ACL、头像裁剪）。
- `content` 返回 `{ body, mimeType, filename }`，与 Task 2 的 `Content-Disposition` 一致。
- 前端上传的 `space_id` 来自 FormData（字符串），`spaceRef` 同时兼容数字别名与原始 public_id。
- 迁移 `v3.0_0018` 在 `v3.1_*` 之前按文件名排序；runner 按“缺失即执行”处理，已应用过的 `v3.1_*` 不会重跑。
- 公开 URL 的安全取舍已由用户在设计阶段确认。
