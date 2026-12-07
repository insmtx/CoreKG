# 基础设施补齐：通用上传 + 资源级 ACL

> 日期：2026-12-07
> 范围：整块基础设施的第 1、2 项。第 3–5 项（会话画布、分段写入、个人资料扩展）另立设计。
> 目标：让前端已开放页面不再因 `UnsupportedCommandError` 弹“该功能在 V3 暂未开放”，并为后续页面提供可复用底座。

## 背景

前端 90 个 legacy 命令没有 V3 落点。现有底座已经覆盖大部分：

- 对象存储：`ObjectStoragePort`（`packages/framework/src/storage/object-storage.ts`）+ local / S3 适配器。
- 资源级 ACL：`resource_acl` 表（`database/migrations/v3.0_0003__create_authz.sql`）与判定核心 `PermissionService` 已实现，检索、文档读取已按 ACL 下推。
- 缺的不是判定，而是**通用上传接口**和**资源 ACL 管理接口**。

## 非目标

- 不做对象存储清理任务；删除只改状态，对象由后续运维任务回收（沿用 2.2 的取舍）。
- 不做附件转 Markdown（`md_url` 先不返回；前端字段可选）。
- 不做资源写权限（`write/delete`）的 ACL 管理，只开放 `read` 的 deny / allow 列表。
- 不做头像裁剪、图片压缩、病毒扫描；只校验扩展名与大小。
- 不接对象存储公开桶配置；内容读取走服务端流式接口。

## 一、通用上传

### 方案对比

| 方案 | 取舍 |
| --- | --- |
| A. 放进 `document` 包，新增 `uploads` 表 + 上传服务 | 复用现有存储、认证、space 解析、authorizer 与迁移目录；`document` 是唯一已经处理“文件字节”的包。代价是包名语义略宽。**选它。** |
| B. 新建 `file` / `attachment` 包 | 边界更纯，但要改模块索引、装配、AGENTS，增加一个包的维护成本；当前只有 4 个消费方。 |
| C. 只写对象，不落库 | 没有归属、没有审计、无法删除与清理，孤儿对象不可追踪。否决。 |

### 数据模型

新增迁移 `database/migrations/v3.0_0018__create_uploads.sql`：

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

- `space_id = 0` 表示组织级对象（头像、官网 logo），与 `role_bindings.space_id` 的 0 语义一致。
- 对象 key：`org/{orgId}/uploads/{kind}/{publicId}{ext}`，与 `document` 的 key 规则分开，避免文档目录冲突。

### 服务

`packages/modules/document/src/application/upload-service.ts`：

- `create(input)`：校验 kind/purpose/扩展名/大小 → `storage.put` → 写 `uploads` 行；返回 `{ publicId, url, filename, size, mdUrl: undefined }`。
- `contentByPublicId(publicId)`：**不按组织过滤**，只查 `status='active'`；`public_id` 全局唯一，公开路由没有登录上下文。
- `getByPublicId(orgId, publicId)`：给需要登录的元数据/删除路径用。
- `softDelete(orgId, publicId, actorId)`：改 `status='deleted'` 并写审计。
- 限制（对齐 V2 `apps/kechat/internal/apis/file_api.go`）：
  - `image` / `avatar` / `logo`：`.jpg .jpeg .png`，≤ 5 MiB。
  - `attachment`：`.pdf .txt .doc .docx .ofd .ppt .pptx .md .log .json .csv .png .jpg .jpeg .mp4 .mov`，≤ 500 MiB。
- `purpose` 只用于审计与 key 前缀，不参与权限判断。
- `shortcut: 沿用现有 Buffer 版 ObjectStoragePort，500 MiB 附件会整块进内存；需要流式上传/下载或 Range 时再扩 Port。`

### HTTP

新增 `packages/modules/document/src/interfaces/upload.routes.ts`：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/v3/uploads` | multipart：`file`、`kind?`、`purpose?`、`space_id?`；登录；返回 `{ id, url, filename, size }` |
| GET | `/v3/uploads/:id/content` | **公开读**，仅按 `public_id` 取对象；`Cache-Control: private, max-age=300` |
| DELETE | `/v3/uploads/:id` | 登录 + 创建者或空间 `write`；软删 |

- `url` 为绝对地址：`PUBLIC_BASE_URL + /v3/uploads/{id}/content`。新增配置 `PUBLIC_BASE_URL`；**部署环境必填**，本地为空时用请求的 `protocol://host`。同步更新 `deployment/env/env.example`、`deployment/env/README.md` 和 compose。
- 公开读的理由：聊天历史里的图片、头像、官网 logo 需要长期稳定 URL，`<img>` 不能带 Bearer。使用 12 位 base62 的不可猜 ID，行为对齐 V2 的公开 URL。
- 创建权限：带 `space_id`（public id）时通过 `SpaceDirectory` 解析，并要求该空间 `write`；未知或跨组织空间 404。不传 `space_id` 则为组织级（`space_id=0`），只要求登录。
- 部署同步：`deployment/build/nginx.conf` 加 `client_max_body_size 1024m;`（默认 1 MiB 会把 5 MiB 图片和文档上传都挡掉）；`PUBLIC_BASE_URL` 写进 `.env.example` 与 README。

### 前端映射

- `chat.UploadImage`、`chat.UploadAttachment` → `POST /v3/uploads`（`kind=image|attachment`）。
- `account.UploadCustomerImage`、`account.UploadOrganizeLogo`、`account.UploadWebSiteLogo` → `POST /v3/uploads`（`kind=avatar|logo`）。
- 返回字段映射：`{ url, id }`；`md_url` 不返回，前端已按可选处理。
- 仍走 `uploadWithProgress`，保留进度回调。

## 二、资源级 ACL 管理

### 方案对比

| 方案 | 取舍 |
| --- | --- |
| A. 在 `permission` 增加 `ResourceAclService`，路由挂在 `document` | `permission` 保持判定核心，管理能力同包；document 路由已有资源解析与 `write` 校验。**选它。** |
| B. 单独的 `/v3/acl` 路由 | 需要自己解析每个资源到 space，重复 document 已有逻辑。 |
| C. 只在前端隐藏权限入口 | 用户已明确要真后端，否决。 |

### 身份约定（bans / allows 用什么 id）

`resource_acl.subject_id` 是内部 `users.id`；前端 `FilePermissionSidebar` 的 `BanList` 是 `useUserData().userList` 的 `value`，由 `listEmployee` 经 `v2Employee` 得到 `numericId(member.id)`（每浏览器 localStorage 别名）。两者不能直接互通。

约定：

- **HTTP 契约用成员（employee）public_id 字符串**，与空间 ACL 的 `manager_ids` / `viewer_ids` 一致；不使用内部 user id，也不使用前端本地数字别名。
- `permission.ResourceAclService` 内部仍用**内部 user id**（与 `SpaceAclService` 一致），由文档路由完成 public_id ↔ user_id 映射。
- 前端 `docs.ts` 映射层：`GetResourcePerm` 把每个 banned public_id 经 `numericId()` 转成数字别名（与 `v2Employee` 同一别名表，侧边栏能对上名字）；`SetResourcePerm` 把 `ban_list` 数字经 `publicIdOf()` 转回 public_id。抽屉加载时已建立别名，保存前不会出现未知数字。
- 未知或跨组织成员 public_id → 400 `unknown member id`（与空间 ACL 相同）。

### 服务与仓储

`packages/modules/permission/src/application/resource-acl-service.ts`（输入输出均为内部 id）：

- `read(input)`：返回 `{ scope, bans: Id[], allows: Id[] }`。
  - `scope` 取 `knowledge_spaces.public_scope`（company/custom）。
  - `bans` = `subject_type='user'`、`action='read'`、`effect='deny'` 的 subject_id。
  - `allows` = 同条件 `effect='allow'`。
- `replaceBans(input)`：同一事务内：
  1. 删除该资源 `action='read'`、`subject_type='user'`、`effect='allow'` 且 `subject_id IN 新 bans` 的行——ban 覆盖旧 allow；
  2. 删除该资源 `action='read'`、`subject_type='user'`、`effect='deny'` 的全部行；
  3. 批量插入 deny（`created_by = actorId`）。
  未被 ban 的显式 allow 保留。
  - 依据：`uk_resource_acl(resource_type, resource_id, subject_type, subject_id, action)` 不含 `effect`，同一主体同一资源同一动作只能有 allow 或 deny 一行；不先清 allow 会撞唯一索引。
- 仓储新增 `listResourceAcl` / `replaceResourceAcl`，使用 Kysely + `withTransaction`；不新增表。

`packages/modules/permission/src/index.ts` 导出 `createResourceAclService(db)`。

### HTTP

在 `document.routes.ts` 增加两条路由（只处理 `document`，passage 等后续按需扩展）：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/v3/documents/:id/acl` | 需要该文档 `write`；返回 `{ scope, bans: string[], allows: string[] }`（成员 public_id） |
| PUT | `/v3/documents/:id/acl` | 需要 `write`；body `{ bans: string[] }`；整体替换 deny 列表 |

- document 包不 import permission，也不 import tenancy；在 `DocumentRouteDeps` 里加两个结构接口：
  - `ResourceAclAdminLike`：由 `createResourceAclService(db)` 注入，入参为内部 user id。
  - `MemberDirectory`：由 tenancy 新增的 `createMemberDirectory(db)` 注入，提供 `userIdsByPublicIds(orgId, publicIds)` 与 `publicIdsByUserIds(orgId, userIds)`；复用已有 `findUserIdsByEmployeePublicIds` / `findEmployeePublicIdsByUserIds`。
- `:id` 用文档 public_id；内部解析成 id + spaceId，再传给 ACL 服务。
- 请求体校验：`bans` 必须是字符串数组、去重、最多 1000；超 400。这是 1.3 文档写明的单资源主体上限。

### 前端映射

- `forest.GetResourcePerm`（`resource_type='forest_file'`）→ `GET /v3/documents/{id}/acl`，返回 `{ access_result: { BanList: bans.map(numericId), ManagerList: [], ViewerList: allows.map(numericId), ScopeType: scope } }`。
- `forest.SetResourcePerm` → `PUT /v3/documents/{id}/acl`，body `{ bans: perm_option.ban_list.map(publicIdOf) }`。
- `resource_type` 不是 `forest_file` 时抛 `UnsupportedCommandError`，避免误映射。
- 解开 `kbPermissions` 之外的文件级权限入口；空间/知识库级权限继续走已有 `updateForestWithPerm`。

## 三、验证

后端（模块内测试，连真实 PG 的用例用环境变量守卫）：

1. 上传：multipart 落对象 + `uploads` 行；`GET content` 返回原字节与 mime；超 5 MiB 图片 400；非法扩展名 400；删除后 content 404。
2. 上传权限：未登录 401；带 `space_id` 但无 write 403；跨组织空间 404；删除他人组织级上传 403。
3. ACL：PUT bans 后 `PermissionService.check` 对该成员返回 `explicit_deny`；同一成员原有 allow 被 ban 覆盖且不撞唯一索引；未 ban 的 allow 保留；跨组织 GET 404；未知成员 public_id 400；`bans` 非字符串 400。
4. 前端：`legacy-docs.test.ts` 断言 `GetResourcePerm` 返回的 BanList 与 `listEmployee` 的 `uin` 同一别名、`SetResourcePerm` 能转回 public_id；上传返回的 url 可拼进消息。

## 四、风险与后续

- 公开 URL 只靠不可猜 `public_id`；拿到链接即可读。与 V2 行为一致，但要在安全评审里确认可接受。
- 附件不解析 Markdown，`md_url` 为空；依赖该字段的页面在 M7 再接 processing。
- `resource_acl` 的 `expires_at` 暂不通过接口写入；过期清理留给后续任务。
- 后续第 3–5 项：
  - 会话画布：`chat_canvas` 表 + `/v3/chat/sessions/:id/canvas`。
  - 分段写入：`passage` 增加 chunk 更新/删除/重切/禁用接口。
  - 个人资料扩展：头像复用上传；手机号换绑走 OTP；微信换绑与 1.1 范围冲突，建议不做。
