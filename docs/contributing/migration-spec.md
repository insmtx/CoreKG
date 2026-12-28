# 数据库迁移脚本规范

- 状态：现行，迁移规则的唯一出处
- 适用范围：`database/migrations/`
- 实现：`packages/framework/src/db/migrate.ts`（discover / run），由服务启动自动调用

## 执行

- 服务启动时、开始监听前自动执行缺失迁移（API / Worker，设置了 `DATABASE_URL` 时）；没有独立 `migrate` 命令。
- 多副本同时启动由 `pg_advisory_lock(hashtext('v3_schema'))` 串行化：先到者执行，后到者等待并跳过已应用记录。
- 已应用脚本只校验 checksum；不一致、脚本语法错误或 DDL 失败都让本次启动失败，不进入半可用状态。
- 迁移脚本随镜像发布，运行时只读；运行账号需要目标 database 的 DDL 权限。
- 回滚靠备份或前滚修复，不做 down migration。

## 基本规则

- **forward-only**：已发布的脚本不修改、不回滚；变更一律新增脚本。
- 每个脚本在**一个事务**内执行，DDL 与 `v3_schema_migrations` 记录同事务提交。

## 数据库与记录表

- 使用独立 database `corekg_v3`。
- 记录表：`v3_schema_migrations(version varchar(64) primary key, checksum varchar(64) not null, applied_at timestamptz not null default now())`。
- 不读写历史库的表与迁移记录。
- 客户环境强制同库时，建独立 schema `v3` 与 `v3.schema_migrations`，仍不碰其他业务的表。

## 文件命名

```
v3.<minor>_<seq>__<action>.sql
```

| 段 | 说明 | 示例 |
| --- | --- | --- |
| `v3.<minor>` | 主版本 | `v3.0` |
| `<seq>` | 四位序号，按创建顺序递增 | `0001`, `0002` |
| `<action>` | 动作，小写 + 下划线 | `create_core`, `add_acl` |

示例：`v3.0_0001__create_core.sql`、`v3.0_0002__create_authz.sql`。

- 文件名全小写、数字、下划线。
- 序号不复用；删除或废弃的脚本保留占位说明，不回头改号。

## 兼容规则（Expand → Migrate → Contract）

| 场景 | 规则 |
| --- | --- |
| 加字段 | 先加 nullable 或带 default 的列；回填后再收紧 `NOT NULL`；不在已有表上直接加无默认值的 `NOT NULL` |
| 改字段 | 禁止原地改类型/语义；新列 + 双写 + 回填 + 切读 + 旧列延迟删除 |
| 删字段 | 先停止读写，至少保留一个发布窗口，再删 |
| 重命名 | 视为“加新列 + 迁移 + 删旧列”，不 `ALTER ... RENAME` |
| 枚举 | 只追加值，不复用、不删除；消费端必须容忍未知值 |
| 主键 / 外键 | `bigint` 主键；`public_id`、`org_id`、`namespace_id` 创建后不可变 |
| JSONB | 只放扩展属性，带 `schema_version`；核心查询/过滤字段必须是真实列 |
| 版本化数据 | 文档、Passage、`model_profiles(scene='embedding')`、本体用版本行 + 别名切换，不原地覆盖 |
| 索引 | 大表先 `CREATE INDEX CONCURRENTLY`，再 `ALTER TABLE ... VALIDATE`；单独事务，不能与其它语句混在一个脚本里 |

## 权限与命名

索引统一前缀：`uk_` 唯一索引，`idx_` 普通索引；外键 `fk_<table>_<ref>`。所有业务表带 `org_id`、`namespace_id`（或可推导父外键），并建 `(namespace_id, status)` 索引；插件资源表同样遵守。豁免：`ontology_families` 为 org 级本体家族资源，不带 `namespace_id` 与 `status`（迁移 `v3.6_0002__create_ontology_foundation.sql`），不建 `(namespace_id, status)` 索引。

## 编写注意事项

- 标识符统一双引号，不用 MySQL 反引号；保留字（`"user"`、`"group"`、`"key"`）必须加引号。
- 字符串含反斜杠时用 `E'...'`。
- 显式写入 `id` 后校准序列：
  `SELECT setval(pg_get_serial_sequence('"t1"', 'id'), COALESCE((SELECT MAX(id) FROM "t1"), 1), true);`
- 布尔列用 `TRUE` / `FALSE`，不要写 `0` / `1`。
- 多条有外键关联的数据插入用 CTE，一条语句完成：

```sql
WITH a AS (
  INSERT INTO "t1" ("id", "name") VALUES (1, 'a') RETURNING "id"
)
INSERT INTO "t2" ("id", "name", "t1_id") SELECT 1, 'b', "id" FROM a;
```

## CI 门禁

- 迁移 lint 拦截已发布脚本中的 `DROP`、`RENAME`、`ALTER TYPE`；确需删除时走 Contract 脚本并标注审批。
- OpenAPI / JSON Schema 做兼容性 diff；破坏性变更必须发新版本。
- Kysely 类型由 Schema 生成，生成物不手改。
