# 账号与登录重写实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 `tenancy` 模块落地登录、初始化、多组织身份、成员/部门/员工档案、登录配置与兼容 JWT，并配套 React 管理页。

**Architecture:** 身份与租户仍在 `packages/modules/tenancy`，按 `domain / application / infrastructure / interfaces` 四层扩展。外部 provider（阿里云短信、SMTP、微信、GitHub）在 `packages/integrations` 实现 `tenancy` 声明的 Port，由 `backend/corekg` 注入，模块不反向依赖 integrations。数据全部落 PG，refresh token、验证码、限流不依赖 Redis。

**Tech Stack:** TypeScript、Fastify、Kysely、PostgreSQL、Vitest、React + React Router、Vite。

**Spec:** `docs/design/V3_1.1_身份与租户.md`

## Global Constraints

- TypeScript strict；禁止 `any` 与忽略类型错误。
- 业务代码只进 `packages/modules/tenancy/src/{domain,application,infrastructure,interfaces}`；公开边界只经 `src/index.ts`。
- `tenancy` 不得 import `@corekg/integrations`；Port 定义在 `tenancy`，实现由 `backend/corekg` 注入。
- 迁移只增不改；本计划新增 `database/migrations/v3.0_0002__create_auth.sql`。
- 新表主键 `bigserial`，对外 `public_id varchar(12)`；org 级表带 `org_id` 与 `(org_id, status)` 索引。
- JWT 固定 HS256，claims 必须含 `c/t/e/i/a/l` 与 `iat/exp`；`a` 固定 `user`。
- 禁止默认密码；API Key 只存 hash；密码、验证码、secret、完整 token 不进日志与响应。
- 单测用 fake repository；PG 测试用 `TEST_DATABASE_URL` 守卫；外部 provider 测试只 mock，不真连网络。
- 每个任务结束跑 `pnpm lint && pnpm typecheck && pnpm test`；最终跑 `pnpm build`。
- 完成任何任务前，必须实际运行对应测试并看到 PASS。

## Review Focus

- 跨 org 越权：用户 A 不能通过 UIN、成员、部门、Key 读到 org B 的任何数据；所有查询必须带 `org_id`。
- JWT 边界：`e` 与 `exp` 不一致、过期、`a != user`、issuer secret 错误、签名篡改必须全部拒绝。
- 初始化竞态：两个并发 `POST /v3/bootstrap` 只能成功一个，第二个 409，不能建出两个 org。
- 验证码与限流：过期、重复使用、超次数、冷却期内的请求必须拒绝；限流窗口不能被失败重置。
- 泄密：响应与日志不得出现 `password_hash`、`secret`、验证码明文、完整 JWT/API Key。

---

### Task 1: 认证 Schema 迁移

**Files:**
- Create: `database/migrations/v3.0_0002__create_auth.sql`
- Create: `packages/modules/tenancy/tests/schema.test.ts`
- Read: `docs/design/V3_1.1_身份与租户.md` §数据模型

**Interfaces:**
- Produces: 表 `user_identifications`、`employees`、`departments`、`employee_departments`、`external_identities`、`jwt_settings`、`login_settings`、`integration_settings`、`refresh_tokens`、`verification_codes`、`auth_attempts`、`pending_registrations`、`oauth_states`、`cli_auth_sessions`；`users` 新列 `phone/password_hash/password_changed/avatar_url/bio/last_login_at`；`api_keys.uin_id`。

- [ ] **Step 1: 写迁移失败测试**

`packages/modules/tenancy/tests/schema.test.ts`：

```ts
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { Client } from "pg";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, destroyDb, runMigrations, type Db } from "@corekg/framework";

const url = process.env.TEST_DATABASE_URL;
const schema = `auth_test_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

describe.skipIf(!url)("auth schema", () => {
  let db: Db;
  beforeAll(async () => {
    const admin = new Client({ connectionString: url });
    await admin.connect();
    await admin.query(`create schema ${schema}`);
    await admin.end();
    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));
  });
  afterAll(async () => {
    await destroyDb(db);
    const admin = new Client({ connectionString: url });
    await admin.connect();
    await admin.query(`drop schema ${schema} cascade`);
    await admin.end();
  });
  it("creates auth tables and alters users", async () => {
    const tables = await sql<{ table_name: string }>`
      select table_name from information_schema.tables where table_schema = ${schema}
    `.execute(db);
    expect(tables.rows.map((row) => row.table_name)).toEqual(
      expect.arrayContaining([
        "user_identifications", "employees", "departments", "employee_departments",
        "external_identities", "jwt_settings", "login_settings", "integration_settings",
        "refresh_tokens", "verification_codes", "auth_attempts", "pending_registrations",
        "oauth_states", "cli_auth_sessions",
      ]),
    );
    const columns = await sql<{ column_name: string; is_nullable: string }>`
      select column_name, is_nullable from information_schema.columns
      where table_schema = ${schema} and table_name = 'users'
    `.execute(db);
    const byName = new Map(columns.rows.map((row) => [row.column_name, row.is_nullable]));
    for (const name of ["phone", "password_hash", "password_changed", "avatar_url", "bio", "last_login_at"]) {
      expect(byName.has(name)).toBe(true);
    }
    expect(byName.get("org_id")).toBe("YES");
    expect(byName.get("email")).toBe("YES");
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `TEST_DATABASE_URL=postgres://... pnpm --filter @corekg/tenancy test -- schema`
Expected: FAIL，表/列不存在。

- [ ] **Step 3: 写迁移脚本**

按设计文档建表。关键顺序：

1. `create table user_identifications (...)`，再建 `employees`、`departments`、`employee_departments`、`external_identities`、`jwt_settings`、`login_settings`、`integration_settings`、`refresh_tokens`、`verification_codes`、`auth_attempts`、`pending_registrations`、`oauth_states`、`cli_auth_sessions`。
2. `alter table users`：`org_id drop not null`、`email drop not null`，加新列。
3. `alter table users add constraint ck_users_identifier check (email is not null or phone is not null)`。
4. `alter table api_keys add column uin_id bigint references user_identifications(id)`。
5. 建 `uk_users_email`、`uk_users_phone` 与各表唯一/普通索引。

- [ ] **Step 4: 跑测试确认通过**

Run: 同 Step 2
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add database/migrations/v3.0_0002__create_auth.sql packages/modules/tenancy/tests/schema.test.ts
git commit -m "feat: add auth and identity schema"
```

---

### Task 2: 密码、JWT、验证码与领域类型

**Files:**
- Create: `packages/modules/tenancy/src/domain/identity.ts`
- Create: `packages/modules/tenancy/src/domain/organization.ts`
- Create: `packages/modules/tenancy/src/domain/auth.ts`
- Create: `packages/modules/tenancy/src/domain/login-setting.ts`
- Create: `packages/modules/tenancy/src/infrastructure/password-hasher.ts`
- Create: `packages/modules/tenancy/src/infrastructure/jwt-signer.ts`
- Create: `packages/modules/tenancy/src/infrastructure/tokens.ts`
- Create: `packages/modules/tenancy/tests/primitives.test.ts`
- Modify: `packages/modules/tenancy/src/domain/tenancy.ts`（改为 re-export，避免重复定义）

**Interfaces:**
- Produces:
  - `hashPassword(password: string): Promise<string>`
  - `verifyPassword(password: string, stored: string): Promise<boolean>`
  - `signJwt(claims: JwtClaims, secret: string): string`
  - `verifyJwt(token: string, secretFor: (issuer: string) => Promise<string | undefined>): Promise<JwtClaims>`
  - `generateOtp(): string`、`hashOtp(code: string): string`
  - `generateRefreshToken(): string`、`generateApiKey(): string`、`hashToken(token: string): string`
  - `LOGIN_WAY` 常量与 `LoginWay` 类型
  - 外部配置类型：`AliyunSmsConfig { accessKeyId; accessKeySecret; regionId; signName; templateCode }`、`SmtpConfig { addr; username; password; nickname; from }`、`OAuthProviderConfig { appId; appSecret; clientId?; clientSecret?; agentId? }`
  - 外部 Port：`SmsSender { sendVerifyCode(input: { phone: string; code: string; config: AliyunSmsConfig }): Promise<void> }`、`EmailSender { sendVerifyCode(input: { email: string; code: string; config: SmtpConfig }): Promise<void> }`、`OAuthProvider { buildAuthorizeUrl(input: { state; redirectUri; config }): string; exchangeCode(input: { code; redirectUri; config }): Promise<OAuthProfile> }`
  - `OAuthProfile { provider: string; externalId: string; unionId?: string; displayName?: string; avatarUrl?: string; email?: string }`

- [ ] **Step 1: 写失败测试**

`tests/primitives.test.ts` 至少覆盖：

```ts
it("verifies the right password and rejects the wrong one", async () => {
  const stored = await hashPassword("correct horse");
  expect(await verifyPassword("correct horse", stored)).toBe(true);
  expect(await verifyPassword("wrong", stored)).toBe(false);
});

it("rejects a tampered or wrong-audience JWT", async () => {
  const token = signJwt(claims({ a: "user", e: now + 60, exp: now + 60 }), "s1");
  await expect(verifyJwt(token, async () => "s2")).rejects.toThrow();
  const bad = signJwt(claims({ a: "admin" }), "s1");
  await expect(verifyJwt(bad, async () => "s1")).rejects.toThrow(/audience|user/);
});

it("rejects when e and exp disagree", async () => {
  const token = signJwt(claims({ e: now - 1, exp: now + 60 }), "s1");
  await expect(verifyJwt(token, async () => "s1")).rejects.toThrow(/expired|exp/);
});

it("generates the compatible claim-shaped tokens", () => {
  expect(generateOtp()).toMatch(/^\d{6}$/);
  expect(generateRefreshToken()).toHaveLength(16);
  expect(generateApiKey()).toMatch(/^yg-[0-9a-f]{32}$/);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @corekg/tenancy test -- primitives`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现**

- 密码：`scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 })`，存 `scrypt$16384$8$1$<salt_b64>$<hash_b64>`，比较用 `timingSafeEqual`。
- JWT：base64url(header).base64url(payload).base64url(HMAC-SHA256)，`verifyJwt` 先解析 payload 的 `i` 取 secret，再验签，再校验 `a==='user'`、`e===exp`、`e>now`。
- 类型按设计文档 §数据模型与 §令牌模型；`claims()` 测试辅助只放在测试文件。

- [ ] **Step 4: 跑测试确认通过**

Run: 同 Step 2
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/modules/tenancy/src packages/modules/tenancy/tests/primitives.test.ts
git commit -m "feat: add password, jwt and token primitives"
```

---

### Task 3: Repository Ports 与 PostgreSQL 实现

**Files:**
- Create: `packages/modules/tenancy/src/application/ports/auth-repository.ts`
- Create: `packages/modules/tenancy/src/application/ports/identity-repository.ts`
- Create: `packages/modules/tenancy/src/application/ports/organization-repository.ts`
- Create: `packages/modules/tenancy/src/application/ports/login-setting-repository.ts`
- Create: `packages/modules/tenancy/src/infrastructure/postgres-identity.repository.ts`
- Create: `packages/modules/tenancy/src/infrastructure/postgres-organization.repository.ts`
- Create: `packages/modules/tenancy/src/infrastructure/postgres-auth.repository.ts`
- Create: `packages/modules/tenancy/src/infrastructure/postgres-login-setting.repository.ts`
- Create: `packages/modules/tenancy/tests/repositories.test.ts`
- Modify: `packages/modules/tenancy/src/application/ports.ts`（re-export 新 ports）

**Interfaces:**
- Produces（实现必须逐字匹配这些签名）：

```ts
export interface CreateUserInput {
  email?: string;
  phone?: string;
  displayName?: string;
  passwordHash?: string;
}

export interface IdentityRepository {
  findUserByEmail(email: string): Promise<User | undefined>;
  findUserByPhone(phone: string): Promise<User | undefined>;
  findUserById(id: Id): Promise<User | undefined>;
  createUser(input: CreateUserInput): Promise<User>;
  updateUserPassword(id: Id, passwordHash: string): Promise<void>;
  updateUserLastLogin(id: Id): Promise<void>;
  updateUserStatus(id: Id, status: string): Promise<void>;
  updateUserProfile(id: Id, input: Partial<Pick<User, "displayName" | "avatarUrl" | "bio" | "phone">>): Promise<User>;
  findUinById(id: Id): Promise<UserIdentification | undefined>;
  listUins(userId: Id, issuer: string): Promise<UserIdentification[]>;
  createUin(input: { userId: Id; orgId: Id | null; subjectType: "company" | "individual"; issuer: string; name: string }): Promise<UserIdentification>;
  findExternalIdentity(provider: string, externalId: string): Promise<ExternalIdentity | undefined>;
  createExternalIdentity(input: { provider: string; externalId: string; unionId?: string; userId: Id }): Promise<void>;
}

export interface OrganizationRepository {
  getOrganization(orgId: Id): Promise<Organization | undefined>;
  listOrganizationsForUser(userId: Id): Promise<Organization[]>;
  createOrganization(name: string): Promise<Organization>;
  findEmployee(orgId: Id, userId: Id): Promise<Employee | undefined>;
  listEmployees(orgId: Id): Promise<Employee[]>;
  createEmployee(input: { orgId: Id; userId: Id; uinId: Id; sysRole: SysRole }): Promise<Employee>;
  updateEmployee(id: Id, input: { sysRole?: SysRole; status?: string }): Promise<Employee>;
  listDepartments(orgId: Id): Promise<Department[]>;
  createDepartment(input: { orgId: Id; parentId: Id | null; name: string; sort?: number }): Promise<Department>;
  updateDepartment(id: Id, input: { name?: string; parentId?: Id | null; sort?: number }): Promise<Department>;
  setEmployeeDepartments(employeeId: Id, departmentIds: Id[]): Promise<void>;
  hasOrganizations(): Promise<boolean>;
}

export interface AuthRepository {
  findPrincipalByKeyHash(keyHash: string): Promise<Principal | undefined>;
  createApiKey(input: { orgId: Id; userId: Id; uinId: Id; name: string; plaintext: string; expiresAt?: Date }): Promise<void>;
  listApiKeys(orgId: Id): Promise<ApiKey[]>;
  disableApiKey(orgId: Id, publicId: string): Promise<boolean>;
  upsertRefreshToken(userId: Id, tokenHash: string, expiresAt: Date): Promise<void>;
  consumeRefreshToken(userId: Id, tokenHash: string): Promise<boolean>;
  insertVerificationCode(input: { scene: string; channel: "email" | "phone"; identifier: string; codeHash: string; expiresAt: Date }): Promise<void>;
  consumeVerificationCode(input: { scene: string; channel: "email" | "phone"; identifier: string; codeHash: string }): Promise<boolean>;
  incrementAttempt(key: string, windowSeconds: number): Promise<number>;
  resetAttempt(key: string): Promise<void>;
  createPendingRegistration(input: { tokenHash: string; provider: string; profile: unknown; issuer: string; expiresAt: Date }): Promise<void>;
  consumePendingRegistration(tokenHash: string): Promise<PendingRegistration | undefined>;
  createOAuthState(input: { stateHash: string; provider: string; domainName: string; redirectUri: string; expiresAt: Date }): Promise<void>;
  consumeOAuthState(stateHash: string): Promise<OAuthState | undefined>;
  createCliSession(input: { deviceCodeHash: string; userCode: string; expiresAt: Date }): Promise<void>;
  findCliSessionByDeviceCode(hash: string): Promise<CliSession | undefined>;
  findCliSessionByUserCode(userCode: string): Promise<CliSession | undefined>;
  approveCliSession(userCode: string, userId: Id, apiKeyId: Id, apiKeyPlaintext: string): Promise<void>;
  denyCliSession(userCode: string, userId: Id): Promise<void>;
  takeApprovedCliKey(deviceCodeHash: string): Promise<string | undefined>;
}

export interface LoginSettingRepository {
  findLoginSetting(domainName: string, path: string | undefined): Promise<LoginSetting | undefined>;
  listLoginSettings(): Promise<LoginSetting[]>;
  createLoginSetting(input: CreateLoginSettingInput): Promise<LoginSetting>;
  updateLoginSetting(id: Id, input: UpdateLoginSettingInput): Promise<LoginSetting>;
  deleteLoginSetting(id: Id): Promise<void>;
  findJwtSetting(issuer: string): Promise<JwtSetting | undefined>;
  listJwtSettings(): Promise<JwtSetting[]>;
  upsertJwtSetting(input: JwtSetting): Promise<JwtSetting>;
  findIntegrationSetting(kind: IntegrationKind): Promise<IntegrationSetting | undefined>;
  listIntegrationSettings(): Promise<IntegrationSetting[]>;
  upsertIntegrationSetting(kind: IntegrationKind, config: unknown): Promise<IntegrationSetting>;
}
```

- [ ] **Step 1: 写 PG 失败测试**

`tests/repositories.test.ts`（`describe.skipIf(!process.env.TEST_DATABASE_URL)`）在临时 schema 内跑迁移，至少断言：

```ts
it("creates and finds a user, uin and employee within one org", async () => {
  const user = await identity.createUser({ email: "a@example.com", displayName: "A" });
  const org = await orgs.createOrganization("Acme");
  const uin = await identity.createUin({ userId: user.id, orgId: org.id, subjectType: "company", issuer: "corekg", name: "A" });
  const employee = await orgs.createEmployee({ orgId: org.id, userId: user.id, uinId: uin.id, sysRole: "sys_admin" });
  expect((await identity.findUserByEmail("a@example.com"))?.id).toBe(user.id);
  expect((await orgs.findEmployee(org.id, user.id))?.uinId).toBe(uin.id);
  expect(employee.orgId).toBe(org.id);
});

it("does not return another org's employee", async () => {
  // org B 无该用户 → undefined
});

it("consumes a refresh token once", async () => {
  await auth.upsertRefreshToken(1, hashToken("t"), future);
  expect(await auth.consumeRefreshToken(1, hashToken("t"))).toBe(true);
  expect(await auth.consumeRefreshToken(1, hashToken("t"))).toBe(false);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `TEST_DATABASE_URL=... pnpm --filter @corekg/tenancy test -- repositories`
Expected: FAIL。

- [ ] **Step 3: 实现 ports 与 Kysely repository**

- 每个 insert 用 `withPublicIdRetry` 与 `on conflict (public_id) do nothing`。
- 所有按 org 的查询显式带 `org_id`；`findEmployee`、`listEmployees`、`listDepartments` 必须收 `orgId`。
- `consumeVerificationCode` 用单条 `update ... where ... and consumed_at is null and expires_at > now() returning ...`。
- `incrementAttempt` 用 `insert ... on conflict (key) do update`，窗口过期时重置 count。
- 映射函数与现有 `postgres-tenancy.repository.ts` 风格一致。

- [ ] **Step 4: 跑测试确认通过**

Run: 同 Step 2
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/modules/tenancy/src/application/ports packages/modules/tenancy/src/infrastructure packages/modules/tenancy/tests/repositories.test.ts
git commit -m "feat: add identity repositories"
```

---

### Task 4: 外部 Port 与 integrations 适配器

**Files:**
- Create: `packages/integrations/package.json`
- Create: `packages/integrations/tsconfig.json`
- Create: `packages/integrations/tsconfig.build.json`
- Create: `packages/integrations/src/index.ts`
- Create: `packages/integrations/src/sms/aliyun-sms.ts`
- Create: `packages/integrations/src/email/smtp-email.ts`
- Create: `packages/integrations/src/oauth/wechat.ts`
- Create: `packages/integrations/src/oauth/github.ts`
- Create: `packages/integrations/tests/integrations.test.ts`
- Modify: root `pnpm-workspace.yaml`（若 `packages/*` 未覆盖）

**Interfaces:**
- Consumes from `@corekg/tenancy`: `SmsSender`、`EmailSender`、`OAuthProvider`、`AliyunSmsConfig`、`SmtpConfig`、`OAuthProviderConfig`。
- Produces：
  - `createAliyunSmsSender(): SmsSender`
  - `createSmtpEmailSender(): EmailSender`
  - `createWechatOAuthProvider(way: "wechat_web" | "wechat_mp" | "work_wechat"): OAuthProvider`
  - `createGithubOAuthProvider(): OAuthProvider`
- Port 约定：配置由调用方传入（来自 `integration_settings` / `login_settings`），适配器无状态。

- [ ] **Step 1: 写失败测试**

用 `vi.stubGlobal("fetch", ...)` 断言：

```ts
it("builds the wechat web authorize url", () => {
  const provider = createWechatOAuthProvider("wechat_web");
  const url = new URL(provider.buildAuthorizeUrl({ state: "s", redirectUri: "https://x/cb", config: { appId: "wx1", appSecret: "sec" } }));
  expect(url.host).toBe("open.weixin.qq.com");
  expect(url.searchParams.get("appid")).toBe("wx1");
  expect(url.searchParams.get("state")).toBe("s");
});

it("exchanges a github code and returns the identity", async () => {
  vi.stubGlobal("fetch", mockFetch([
    { access_token: "at" },
    { id: 7, login: "octo", name: "Octo", avatar_url: "a" },
    [{ email: "o@example.com", primary: true, verified: true }],
  ]));
  const profile = await createGithubOAuthProvider().exchangeCode({ code: "c", redirectUri: "https://x/cb", config: { clientId: "id", clientSecret: "sec" } });
  expect(profile).toEqual({ provider: "github", externalId: "7", displayName: "Octo", email: "o@example.com" });
});

it("posts the aliyun sms request with the configured template", async () => {
  // 断言 fetch 的 URL 含 SendSms、参数含 PhoneNumbers/TemplateCode/SignName
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @corekg/integrations test`
Expected: FAIL，包不存在。

- [ ] **Step 3: 实现**

- `package.json`：依赖 `@corekg/tenancy`、`@corekg/framework`、`nodemailer`；devDeps `vitest`、`typescript`、`@types/nodemailer`。
- 微信：`wechat_web`/`wechat_mp` 用 `sns/oauth2/access_token` + `sns/userinfo`；`work_wechat` 用 `gettoken` + `getuserinfo`。
- GitHub：`login/oauth/access_token` + `user` + `user/emails`。
- 阿里云短信：按 RPC 签名（HMAC-SHA1）发 `SendSms`；测试只断言请求形状。
- SMTP：`nodemailer.createTransport`；导出可选 `sendMail` 注入点用于测试。

- [ ] **Step 4: 跑测试确认通过**

Run: 同 Step 2
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/integrations
git commit -m "feat: add sms, email and oauth adapters"
```

---

### Task 5: AuthService（密码、验证码、重置、改密）

**Files:**
- Create: `packages/modules/tenancy/src/application/auth-service.ts`
- Create: `packages/modules/tenancy/src/application/dto.ts`
- Create: `packages/modules/tenancy/tests/fakes.ts`
- Create: `packages/modules/tenancy/tests/auth-service.test.ts`

**Interfaces:**
- Consumes: `IdentityRepository`、`OrganizationRepository`、`AuthRepository`、`LoginSettingRepository`、`SmsSender`、`EmailSender`、`hashPassword`、`verifyPassword`、`signJwt`、`verifyJwt`。
- Produces:
  - `AuthService.loginWithPassword(input: PasswordLoginInput): Promise<LoginResult>`
  - `AuthService.loginWithEmailCode(input: CodeLoginInput): Promise<LoginResult>`
  - `AuthService.loginWithPhoneCode(input: CodeLoginInput): Promise<LoginResult>`
  - `AuthService.sendResetCode(input: SendResetCodeInput): Promise<void>`
  - `AuthService.resetPassword(input: ResetPasswordInput): Promise<void>`
  - `AuthService.changePassword(principal: Principal, input: ChangePasswordInput): Promise<void>`
  - `AuthService.me(principal: Principal): Promise<Whoami>`
  - `AuthService.logout(principal: Principal): Promise<void>`（no-op）

`LoginResult` 二选一：

```ts
type LoginResult =
  | { status: "success"; token: string; refreshToken: string; user: UserDto; uin: UinDto; org: OrgDto }
  | { status: "choose_uin"; userId: string; refreshToken: string; uins: UinDto[] }
  | { status: "register"; registerToken: string }
  | { status: "not_registered" };
```

- [ ] **Step 1: 写失败测试**

`tests/auth-service.test.ts` 至少：

```ts
it("logs in with the right password and returns the compatible claim shape", async () => {
  const result = await service.loginWithPassword({ username: "a@example.com", password: "correct horse" });
  expect(result.status).toBe("success");
  const claims = decodePayload(result.token);
  expect(claims).toMatchObject({ c: 11, i: "corekg", a: "user", l: 8 });
  expect(claims.e).toBe(claims.exp);
});

it("returns choose_uin for a user with two organizations", async () => {
  const result = await service.loginWithPassword({ username: "a@example.com", password: "correct horse" });
  expect(result.status).toBe("choose_uin");
  expect(result.uins.map((u) => u.orgId)).toEqual(["org1", "org2"]);
});

it("does not reveal whether the user exists", async () => {
  await expect(service.loginWithPassword({ username: "none@example.com", password: "x" }))
    .rejects.toMatchObject({ code: "unauthenticated", message: "invalid_credentials" });
});

it("rejects a reused or expired code", async () => {
  // 第一次成功，第二次 401；过期码 401
});

it("blocks after five failed password attempts", async () => {
  // 前 5 次 401，第 6 次 429
});

it("resets a password with a valid code and rejects a wrong one", async () => {
  // wrong code 401；right code 后旧密码失败、新密码成功
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @corekg/tenancy test -- auth-service`
Expected: FAIL。

- [ ] **Step 3: 实现**

- 登录解析 `domain_name`，找不到配置 → `404 login_setting_not_found`；`is_enable_password/phone/email` 为 false → `403 provider_disabled`。
- 邮箱/手机登录共用 `findUserByEmail/Phone`；失败统一 `401 invalid_credentials`。
- UIN 选择：0 → `not_registered`；1 → 成功；多 → `choose_uin` + refresh。
- 成功时 `signJwt` + upsert refresh（TTL 300s），更新 `last_login_at`。
- 验证码：发送前查配置与限流；`verification_codes` 存 `sha256(code)`；消费单次。
- 改密：校验旧密码，写新 hash，`password_changed=true`。
- 所有日志只带 `user.publicId`、`org.publicId`。

- [ ] **Step 4: 跑测试确认通过**

Run: 同 Step 2
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/modules/tenancy/src/application packages/modules/tenancy/tests
git commit -m "feat: add password and otp login"
```

---

### Task 6: AuthService（注册、选公司、切换、API Key）

**Files:**
- Modify: `packages/modules/tenancy/src/application/auth-service.ts`
- Create: `packages/modules/tenancy/src/application/api-key-service.ts`
- Create: `packages/modules/tenancy/tests/auth-account.test.ts`

**Interfaces:**
- Produces:
  - `AuthService.register(input: RegisterInput): Promise<LoginResult>`
  - `AuthService.registerOAuth(input: RegisterOAuthInput): Promise<LoginResult>`
  - `AuthService.chooseUin(input: ChooseUinInput): Promise<LoginResult>`
  - `AuthService.switchUin(principal: Principal, uinPublicId: string): Promise<{ token: string }>`
  - `AuthService.listUins(principal: Principal): Promise<UinDto[]>`
  - `ApiKeyService.list(principal): Promise<ApiKeyDto[]>`
  - `ApiKeyService.create(principal, input: { name: string; expiresAt?: Date }): Promise<{ apiKey: string; dto: ApiKeyDto }>`
  - `ApiKeyService.disable(principal, publicId): Promise<void>`

- [ ] **Step 1: 写失败测试**

```ts
it("registers a user, a new org, its default workspace and a sys_admin employee", async () => {
  const result = await service.register({ email: "new@example.com", password: "longenough", name: "New" });
  expect(result.status).toBe("success");
  expect(repo.created.org?.name).toBe("new@example.com");
  expect(repo.created.employee?.sysRole).toBe("sys_admin");
  expect(repo.created.workspace?.name).toBe("default");
});

it("rejects registration when the email exists or allow_register is false", async () => {
  // 409 / 403
});

it("chooses a uin only with a valid unused refresh token", async () => {
  const ok = await service.chooseUin({ userId, refreshToken, uinPublicId });
  expect(ok.status).toBe("success");
  await expect(service.chooseUin({ userId, refreshToken, uinPublicId })).rejects.toMatchObject({ status: 401 });
});

it("switches to another uin only inside the caller user", async () => {
  // 别人的 uin → 404
});

it("returns the api key plaintext once and stores only its hash", async () => {
  const { apiKey } = await apiKeys.create(principal, { name: "ci" });
  expect(apiKey).toMatch(/^yg-[0-9a-f]{32}$/);
  const rows = await repo.listApiKeys(principal.orgId);
  expect(rows[0]?.keyHash).not.toBe(apiKey);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @corekg/tenancy test -- auth-account`
Expected: FAIL。

- [ ] **Step 3: 实现**

- 注册在一个 `withTransaction` 内：`createUser` → `createOrganization` → `createWorkspace('default')` → `createUin(company)` → `createUin(individual)` → `createEmployee(sys_admin)`。
- 邮箱验证码注册与密码注册复用同一 `provisionAccount`。
- `chooseUin` 先 `consumeRefreshToken`，再校验 UIN 属于该 user。
- `switchUin` 从当前 principal 的 `userId` 查 UIN，跨 user 一律 404。
- API Key：`generateApiKey`，存 `hashToken` + 前 8 位，绑定当前 `uinId`。

- [ ] **Step 4: 跑测试确认通过**

Run: 同 Step 2
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/modules/tenancy/src/application packages/modules/tenancy/tests
git commit -m "feat: add registration, uin switching and api keys"
```

---

### Task 7: OAuth、CLI 设备码、OBO

**Files:**
- Create: `packages/modules/tenancy/src/application/oauth-service.ts`
- Create: `packages/modules/tenancy/src/application/cli-auth-service.ts`
- Create: `packages/modules/tenancy/src/application/obo-service.ts`
- Create: `packages/modules/tenancy/tests/oauth-cli-obo.test.ts`

**Interfaces:**
- Produces:
  - `OAuthService.authorizeUrl(provider, input: { domainName: string; redirectUri: string }): Promise<{ url: string; state: string }>`
  - `OAuthService.login(provider, input: { code: string; state: string; domainName?: string }): Promise<LoginResult>`
  - `OAuthService.register(input: RegisterOAuthInput): Promise<LoginResult>`
  - `CliAuthService.start(): Promise<{ deviceCode: string; userCode: string; expiresIn: number; interval: number }>`
  - `CliAuthService.poll(deviceCode: string): Promise<{ status: "pending" | "approved" | "denied"; apiKey?: string }>`
  - `CliAuthService.approve(principal, userCode): Promise<void>`
  - `CliAuthService.deny(principal, userCode): Promise<void>`
  - `OboService.issue(input: { uinId: number; audience?: string; scope?: string }): Promise<{ token: string }>`

- [ ] **Step 1: 写失败测试**

```ts
it("rejects an unknown or expired oauth state", async () => {
  await expect(service.login("github", { code: "c", state: "missing" })).rejects.toMatchObject({ status: 400 });
});

it("returns register for an unbound provider identity when registration is allowed", async () => {
  const result = await service.login("github", { code: "c", state: "ok" });
  expect(result.status).toBe("register");
});

it("mints a 15-minute obo token with login way 0", async () => {
  const { token } = await obo.issue({ uinId: 12, audience: "kg_open_coze" });
  const claims = decodePayload(token);
  expect(claims.l).toBe(0);
  expect(claims.e - claims.t).toBe(900);
  expect(claims.a).toBe("user");
});

it("polls an approved cli session and returns the key once", async () => {
  const { deviceCode, userCode } = await cli.start();
  await cli.approve(principal, userCode);
  expect((await cli.poll(deviceCode)).status).toBe("approved");
  expect((await cli.poll(deviceCode)).status).toBe("denied"); // 已取走
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @corekg/tenancy test -- oauth-cli-obo`
Expected: FAIL。

- [ ] **Step 3: 实现**

- state 落 `oauth_states`，10 分钟，单次消费；provider 从注入的 `oauth` map 取，缺配置 → 501。
- 未绑定身份且 `allow_register` → `pending_registrations` + `registerToken`（随机，哈希入库）。
- `registerOAuth` 消费 pending，调用 Task 6 的 `provisionAccount`。
- CLI：user_code 8 位、device_code 随机；approve 铸 Key 并把明文写 `api_key_plaintext`；`poll` 用单条 `update ... returning` 取走并清空。
- OBO：`l=0`，有效期 900 秒，audience 默认 `kg_open_coze`；路由层做 HMAC（Task 11）。

- [ ] **Step 4: 跑测试确认通过**

Run: 同 Step 2
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/modules/tenancy/src/application packages/modules/tenancy/tests
git commit -m "feat: add oauth, cli device auth and obo"
```

---

### Task 8: 初始化（env 种子 + Web 向导）

**Files:**
- Create: `packages/modules/tenancy/src/application/bootstrap-service.ts`
- Modify: `packages/modules/tenancy/src/infrastructure/seed.ts`
- Modify: `packages/framework/src/config/server-config.ts`（`BOOTSTRAP_ADMIN_PASSWORD`）
- Create: `packages/modules/tenancy/tests/bootstrap.test.ts`

**Interfaces:**
- Produces:
  - `BootstrapService.status(): Promise<{ initialized: boolean; loginUrl: string | null }>`
  - `BootstrapService.initialize(input: BootstrapInput): Promise<void>`
  - `seedFromEnv(config: ServerConfig, service: BootstrapService, logger: Logger): Promise<void>`

```ts
interface BootstrapInput {
  orgName: string;
  adminEmail: string;
  adminPassword: string;
  adminName?: string;
  domainName?: string;
}
```

- [ ] **Step 1: 写失败测试**

```ts
it("seeds once and skips when an organization already exists", async () => {
  await seedFromEnv(config({ orgName: "Acme", adminEmail: "a@example.com", adminPassword: "longenough" }));
  await seedFromEnv(same config);
  expect(repo.countOrganizations()).toBe(1);
});

it("requires an admin password", async () => {
  await seedFromEnv(config({ adminPassword: undefined }));
  expect(repo.countOrganizations()).toBe(0);
});

it("returns 409 on a second web initialize", async () => {
  await service.initialize(input);
  await expect(service.initialize(input)).rejects.toMatchObject({ status: 409 });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @corekg/tenancy test -- bootstrap`
Expected: FAIL。

- [ ] **Step 3: 实现**

- config 增加 `BOOTSTRAP_ADMIN_PASSWORD`，`bootstrap` 只在三个必填项都在时存在。
- `BootstrapService.initialize` 用一个事务；先 `hasOrganizations()`，有则抛 `409 already_initialized`。
- 创建 org、default workspace、admin user、company/individual UIN、sys_admin employee、login setting（若无）、jwt setting（若无；secret 从 `BOOTSTRAP_JWT_SECRET` 或 `randomBytes(32).toString("hex")`）。
- Web 向导的并发串行化放在 repository：`select pg_advisory_xact_lock(hashtext('v3_bootstrap'))`，在事务内先锁后查。
- 旧的 `seedTenancy` 改为调用 `seedFromEnv`。

- [ ] **Step 4: 跑测试确认通过**

Run: 同 Step 2
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/modules/tenancy packages/framework
git commit -m "feat: add env and web bootstrap"
```

---

### Task 9: 成员、部门、员工档案

**Files:**
- Create: `packages/modules/tenancy/src/application/member-service.ts`
- Create: `packages/modules/tenancy/src/application/department-service.ts`
- Create: `packages/modules/tenancy/tests/member-department.test.ts`

**Interfaces:**
- Produces:
  - `MemberService.list(principal, filter): Promise<{ items: MemberDto[]; nextCursor: string | null }>`
  - `MemberService.get(principal, publicId): Promise<MemberDto>`
  - `MemberService.create(principal, input): Promise<MemberDto>`
  - `MemberService.update(principal, publicId, input): Promise<MemberDto>`
  - `MemberService.disable(principal, publicId): Promise<void>`
  - `MemberService.resetPassword(principal, publicId, newPassword): Promise<void>`
  - `DepartmentService.list(principal): Promise<DepartmentDto[]>`
  - `DepartmentService.tree(principal): Promise<DepartmentNode[]>`
  - `DepartmentService.create(principal, input): Promise<DepartmentDto>`
  - `DepartmentService.update(principal, publicId, input): Promise<DepartmentDto>`
  - `DepartmentService.archive(principal, publicId, force: boolean): Promise<void>`

- [ ] **Step 1: 写失败测试**

```ts
it("creates a member with an explicit password and no default", async () => {
  const member = await service.create(principal, { email: "m@example.com", name: "M", password: "longenough" });
  expect(member.email).toBe("m@example.com");
  expect(repo.lastPasswordHash).toMatch(/^scrypt\$/);
  expect(repo.lastPasswordHash).not.toContain("longenough");
});

it("rejects a member from another org with 404", async () => {
  await expect(service.get(principal, "otherOrgMember")).rejects.toMatchObject({ status: 404 });
});

it("builds a department tree and archives only empty departments", async () => {
  const tree = await departments.tree(principal);
  expect(tree[0]?.children[0]?.name).toBe("Child");
  await expect(departments.archive(principal, nonEmptyId, false)).rejects.toMatchObject({ status: 400 });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @corekg/tenancy test -- member-department`
Expected: FAIL。

- [ ] **Step 3: 实现**

- 所有写操作校验 `principal.sysRole === "sys_admin"`（临时；1.3 落地后替换）。
- 成员创建单事务：找/建 user、建 employee、company UIN、`employee_departments`。
- 跨 org 的 public_id 一律 404，不区分“存在但无权”。
- 部门树按 `parent_id` 组装；`archive` 先查成员数，非空且 `!force` → 400。

- [ ] **Step 4: 跑测试确认通过**

Run: 同 Step 2
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/modules/tenancy/src/application packages/modules/tenancy/tests
git commit -m "feat: add member and department management"
```

---

### Task 10: 登录配置、JWT 配置、集成配置

**Files:**
- Create: `packages/modules/tenancy/src/application/login-setting-service.ts`
- Create: `packages/modules/tenancy/tests/login-setting.test.ts`

**Interfaces:**
- Produces:
  - `LoginSettingService.publicSettings(domainName: string, path?: string): Promise<PublicLoginSettings>`
  - `LoginSettingService.list(principal): Promise<LoginSettingDto[]>`
  - `LoginSettingService.create(principal, input): Promise<LoginSettingDto>`
  - `LoginSettingService.update(principal, publicId, input): Promise<LoginSettingDto>`
  - `LoginSettingService.remove(principal, publicId): Promise<void>`
  - `LoginSettingService.listJwt(principal): Promise<JwtSettingDto[]>`
  - `LoginSettingService.upsertJwt(principal, input): Promise<JwtSettingDto>`
  - `LoginSettingService.rotateJwt(principal, issuer): Promise<{ secret: string }>`
  - `LoginSettingService.listIntegrations(principal): Promise<IntegrationSettingDto[]>`
  - `LoginSettingService.upsertIntegration(principal, kind, config): Promise<IntegrationSettingDto>`

- [ ] **Step 1: 写失败测试**

```ts
it("never returns provider secrets from the public settings", async () => {
  const settings = await service.publicSettings("app.example.com");
  expect(JSON.stringify(settings)).not.toContain("wechat_web_secret");
  expect(settings).not.toHaveProperty("config");
});

it("resolves the longest path prefix", async () => {
  // /a/b 优先于 /a
});

it("returns the rotated jwt secret once and masks it afterwards", async () => {
  const { secret } = await service.rotateJwt(principal, "corekg");
  expect(secret).toHaveLength(64);
  const list = await service.listJwt(principal);
  expect(list[0]?.secret).toBeUndefined();
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @corekg/tenancy test -- login-setting`
Expected: FAIL。

- [ ] **Step 3: 实现**

- 公开 DTO 只含设计文档列出的字段；`config` 永不返回。
- `findLoginSetting(domainName, path)` 按最长 path 前缀匹配；精确 domain 优先。
- secret 字段写入接受明文，读取返回 `has_*_secret`。
- JWT rotate 生成 `randomBytes(32).toString("hex")`，返回一次。

- [ ] **Step 4: 跑测试确认通过**

Run: 同 Step 2
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/modules/tenancy/src/application packages/modules/tenancy/tests
git commit -m "feat: add login and jwt settings"
```

---

### Task 11: 契约与 HTTP 路由

**Files:**
- Create: `packages/contracts/src/api/auth.ts`
- Modify: `packages/contracts/src/api/index.ts`、`packages/contracts/src/index.ts`
- Create: `packages/modules/tenancy/src/interfaces/auth.routes.ts`
- Create: `packages/modules/tenancy/src/interfaces/bootstrap.routes.ts`
- Create: `packages/modules/tenancy/src/interfaces/member.routes.ts`
- Create: `packages/modules/tenancy/src/interfaces/department.routes.ts`
- Create: `packages/modules/tenancy/src/interfaces/login-setting.routes.ts`
- Create: `packages/modules/tenancy/src/interfaces/api-key.routes.ts`
- Create: `packages/modules/tenancy/tests/routes.test.ts`

**Interfaces:**
- Consumes: Task 5–10 的 application services。
- Produces: 设计文档 §接口 的全部路由；统一鉴权 preHandler：
  - `authenticate`：JWT 或 `yg-` API Key → `Principal`
  - `requireSysAdmin`：`principal.sysRole === "sys_admin"`

- [ ] **Step 1: 写失败 HTTP 测试**

用 `app.inject`，至少：

```ts
it("returns 401 for missing or bad credentials", async () => {
  expect((await app.inject({ method: "GET", url: "/v3/auth/me" })).statusCode).toBe(401);
  expect((await app.inject({ method: "GET", url: "/v3/auth/me", headers: { authorization: "Bearer nope" } })).statusCode).toBe(401);
});

it("returns 501 when the provider is not configured", async () => {
  const res = await app.inject({ method: "POST", url: "/v3/auth/login/oauth/github", payload: { code: "c", state: "s" } });
  expect(res.statusCode).toBe(501);
});

it("hides secrets from the public settings route", async () => {
  const res = await app.inject({ method: "GET", url: "/v3/auth/settings?domain_name=localhost" });
  expect(res.json()).not.toHaveProperty("config");
});

it("requires sys_admin for login-setting writes", async () => {
  // 普通用户 → 403
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @corekg/tenancy test -- routes`
Expected: FAIL。

- [ ] **Step 3: 实现**

- 路由只做解析、鉴权、调 service、映射 DTO；不写 SQL。
- `authenticate` 统一处理 JWT 与 API Key；失败 `401 unauthenticated`。
- `requireSysAdmin` 失败 `403 permission_denied`。
- OBO 路由额外校验 `X-Knowledge-Identity` HMAC（`exp-iat <= 300`），失败 401；`SERVICE_IDENTITY_SECRET` 未配置返回 501。
- `/v3/bootstrap` 只在 `status.initialized === false` 时放行，否则 409。
- 契约类型放 `packages/contracts`，前后端共用；DTO 不出现内部 `id`、`password_hash`、`secret`。

- [ ] **Step 4: 跑测试确认通过**

Run: 同 Step 2
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/contracts packages/modules/tenancy/src/interfaces packages/modules/tenancy/tests
git commit -m "feat: add auth http routes and contracts"
```

---

### Task 12: 模块装配与 backend 注入

**Files:**
- Modify: `packages/modules/tenancy/src/module.ts`
- Modify: `packages/modules/tenancy/src/index.ts`
- Modify: `backend/corekg/src/modules.ts`
- Modify: `backend/corekg/package.json`
- Modify: `packages/framework/src/config/server-config.ts`
- Create: `packages/modules/tenancy/tests/module.test.ts`

**Interfaces:**
- Produces:
  - `createTenancyModule(deps: TenancyModuleDeps): ModuleDefinition`
  - `TenancyModule = createTenancyModule({})`（保留原导出，缺 provider 时返回 501）
  - `TenancyModuleDeps = { sms?: SmsSender; email?: EmailSender; oauth?: Partial<Record<OAuthProviderName, OAuthProvider>>; clock?: () => Date }`

- [ ] **Step 1: 写失败测试**

```ts
it("skips tenancy without a database", async () => {
  const module = createTenancyModule({});
  const app = createServer(config);
  module.register?.(app, { config, logger: app.log });
  const res = await app.inject({ method: "GET", url: "/v3/auth/me" });
  expect(res.statusCode).toBe(404);
});

it("boots with injected provider ports", async () => {
  // register 成功，路由存在；不真连 provider
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `pnpm --filter @corekg/tenancy test -- module`
Expected: FAIL。

- [ ] **Step 3: 实现**

- `createTenancyModule` 在 `register` 里构造 4 个 repository、7 个 service、全部路由；`onInit` 调 `seedFromEnv`。
- `backend/corekg/src/modules.ts` 用 integrations 构造 `sms/email/oauth` 并注入；`package.json` 加 `@corekg/integrations`。
- `server-config.ts` 增加 `BOOTSTRAP_ADMIN_PASSWORD`、`BOOTSTRAP_ADMIN_NAME`、`BOOTSTRAP_DOMAIN_NAME`、`BOOTSTRAP_JWT_SECRET`、`SERVICE_IDENTITY_SECRET`。

- [ ] **Step 4: 跑测试确认通过**

Run: 同 Step 2
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add packages/modules/tenancy packages/framework backend/corekg
git commit -m "feat: wire tenancy module and provider ports"
```

---

### Task 13: React 登录与管理页

**Files:**
- Modify: `frontend/web/package.json`
- Create: `frontend/web/vite.config.ts`
- Modify: `frontend/web/index.html`
- Create: `frontend/web/src/main.tsx`
- Delete: `frontend/web/src/main.ts`
- Create: `frontend/web/src/api.ts`
- Create: `frontend/web/src/router.tsx`
- Create: `frontend/web/src/pages/LoginPage.tsx`
- Create: `frontend/web/src/pages/BootstrapPage.tsx`
- Create: `frontend/web/src/pages/LoginSettingsPage.tsx`
- Create: `frontend/web/src/pages/JwtSettingsPage.tsx`
- Create: `frontend/web/src/pages/IntegrationsPage.tsx`
- Modify: `frontend/AGENTS.md`（从“占位”改为 React 基线）

**Interfaces:**
- Consumes: `packages/contracts` 的 auth DTO 与 `/v3/*` 接口。
- Produces: `/login`、`/bootstrap`、`/admin/login-settings`、`/admin/jwt-settings`、`/admin/integrations`。

- [ ] **Step 1: 安装依赖并写最小路由**

`react`、`react-dom`、`react-router-dom`、`@vitejs/plugin-react`、`@types/react`、`@types/react-dom`。`tsconfig.json` 设 `"jsx": "react-jsx"`；`vite.config.ts` 注册 `@vitejs/plugin-react`；`index.html` 的入口改为 `/src/main.tsx`。

- [ ] **Step 2: 实现页面**

- 登录：域名、账号、密码、验证码入口；token 存 localStorage；成功后跳 `/`。
- 初始化：`GET /v3/bootstrap/status`，未初始化才显示表单。
- 登录配置：列表 + 编辑表单（开关、标题、logo、app_id、允许注册）；secret 字段显示“已配置”占位。
- JWT 配置：issuer、过期、轮换 secret（只显示一次）。
- 集成配置：SMTP / 阿里云短信表单。

- [ ] **Step 3: 跑构建与类型检查**

Run: `pnpm --filter @corekg/web typecheck && pnpm --filter @corekg/web build`
Expected: PASS。

- [ ] **Step 4: 提交**

```bash
git add frontend
git commit -m "feat: add login and auth admin pages"
```

---

### Task 14: 收口验证与文档

**Files:**
- Modify: `docs/design/V3_1.1_身份与租户.md`（实现偏差回写）
- Modify: `docs/plans/2026-12-04-v3-implementation.md`（勾选 3.1 验收）
- Modify: `AGENTS.md`（业务模块状态）
- Modify: `backend/corekg/README.md`（新 env）

- [ ] **Step 1: 跑四项检查**

Run: `pnpm lint && pnpm typecheck && pnpm test && pnpm build`
Expected: 全部 PASS。

- [ ] **Step 2: 真实 PG 冒烟**

用一次性库（不要用 `corekg_v3`，也不要把 `TEST_DATABASE_URL` 指向它）：

1. 空库启动 → 自动迁移。
2. `GET /v3/bootstrap/status` → `initialized:false`。
3. `POST /v3/bootstrap` → 201/204。
4. `POST /v3/auth/login/password` → 200 + token。
5. `GET /v3/auth/me` → 200；无 token → 401。
6. 重复 `POST /v3/bootstrap` → 409。
7. 创建成员、部门；跨 org 访问 → 404。

- [ ] **Step 3: 核对日志与响应**

确认日志/响应不含 password、验证码、secret、完整 token；只出现 `public_id` 与 `key_prefix`。

- [ ] **Step 4: 更新文档并提交**

```bash
git add docs AGENTS.md backend/corekg/README.md
git commit -m "docs: record account login implementation"
```

---

## Self-Review

- **Spec coverage:** 设计文档 §数据模型 → Task 1；§令牌/密码/验证码 → Task 2/5；§初始化 → Task 8；§登录配置 → Task 10；§接口 → Task 11；§成员/部门 → Task 9；§OAuth/CLI/OBO → Task 7；§管理页 → Task 13；§验收 → Task 14。
- **Frontend:** 本仓无前端测试框架，Task 13 以 `typecheck` + `build` 作为门禁；页面逻辑保持薄，不复制后端规则。
- **Known limits:** 密钥明文入库、无令牌吊销是规格明确取舍，不在计划中“修复”；真实 provider 只在配置齐全时可用。
- **Type consistency:** `Principal`、`LoginResult`、`LoginWay`、`JwtClaims` 在 Task 2 定义，Task 5–11 只引用，不重复定义。
