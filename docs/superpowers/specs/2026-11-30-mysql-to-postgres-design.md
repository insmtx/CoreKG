# MySQL → PostgreSQL 迁移设计
> 历史文档（V2 / 旧 Go 栈）：仅作行为参考与决策记录，不代表 V3 当前实现。现行技术栈见 ../../V3_技术栈.md。

- 日期：2026-11-30
- 状态：已评审，待批准
- 范围：CoreKG 单仓库全部应用；先移除 workflow，再单栈直换 PostgreSQL
- 前置结论：全新部署，无存量数据；不做 MySQL 回退；租户 MySQL 数据面保持不变

## 1. 为什么做

当前所有应用通过 `github.com/ygpkg/yg-go/dbtools/v2` 打开 MySQL，schema 由 GORM `AutoMigrate` 从模型 tag 生成。目标是：

- 统一数据库产品与运维（只维护 PG）。
- 使用 `jsonb` 承载 JSON 字段。
- 为后续 `pgvector` 替换部分 ES 向量检索留出同一个库内的能力。
- 满足信创/合规对数据库选型的要求。

本次只做“数据库方言切换 + workflow 移除”。`pgvector`、JSONB 查询重写、ES 替换是后续独立项目。

## 2. 目标 / 非目标 / 反目标

### 目标

- 所有业务应用只连 PostgreSQL；使用现网配置启动、`AutoMigrate` 建表、种子数据导入均成功。
- `apps/workflow` 及其内嵌启动、前端、compose 服务、`opencoze` 库全部移除。
- 租户 MySQL 能力（Excel Forest 动态库、DB Knowledge、`mysqlplugin`）继续可用。
- `go build ./...`、各 app `make local APP=<app>` 通过；核心链路冒烟通过。

### 非目标

- 不保留业务库 MySQL 双栈/灰度/回滚开关。
- 不做存量数据迁移（无存量数据）。
- 不替换 Elasticsearch / Redis / MinIO / NebulaGraph。
- 不引入 `pgvector`、`citext` 或其他 PG 扩展。
- 不改 API 契约，不重新生成 swagger 文档。
- 不改租户动态 MySQL 的 SQL 生成与探测逻辑。

### 反目标（即使技术可用也算失败）

- 换完后仍需要两套数据库驱动/两套配置才能跑主流程。
- 为了省改动删掉模型上的长度、默认值、非空约束，导致 schema 不可控。
- 把租户 MySQL 功能一起“顺手”改坏。

## 3. 方案回顾（已选）

| 方案 | 结论 |
|---|---|
| A. 单栈直换 PG | **采用**。全新部署下代码最少、无回退负担 |
| B. 双栈可切换 | 放弃。需要 dialect 翻译层与双倍测试，回退需求不成立 |
| C. 只换控制面、coze 库留 MySQL | 放弃。永久留下一个 MySQL 依赖，与目标矛盾 |

类型 tag 采用“逐处改写为 PG 类型”，而不是删除 tag 或运行时翻译。

## 4. Phase 0：移除 workflow

“整体移除”包含以下全部内容：

### 代码与目录

- `apps/workflow/`（整个目录，含 `cmd`、`startup`、`domain`、`infra`、`api` 等）。
- `frontend/workflow/`（整个目录，约 435M）。
- `scripts/mysqlcoze/`（4 个 coze 初始化 SQL）。

### corekg 聚合接线

- `apps/corekg/cmd/main.go`：删除 `wfstartup` import、`maybeStartWorkflow(ctx, configFile)` 调用及其函数。
- `apps/corekg/cmd/init.go`：删除 `wfconf` import、`loadWorkflowConfig` 及其注释。
- 删除后 `apps/corekg/cmd` 不再出现 `workflow` 字样（注释一并清理）。

### 编排与部署

- `docker-compose.yml`：
  - 删除 `coze-static-loader` 服务与 `coze_static` 卷。
  - `keinit` 去掉 `coze_static` 挂载、`coze-static-loader` 依赖。
  - `keinit` 启动参数去掉 `--coze-sql-dir`；**保留默认 `mainRun`（完整初始化）**。
  - 清理文件中“workflow/coze”相关注释。
- `scripts/dev-up.sh`：服务列表、端口列表按 §9 调整。
- `Makefile`：`dev-mysql` 替换为 `dev-postgres`。

### 数据库收口

- `opencoze` 库不再创建。
- `kechat` 的 `model_instance` 是唯一还在用的 coze 表。处理方式：
  - `pkgs/utils/dbutil.Coze()` 直接返回 `dbutil.Chat()`（同库）。
  - `apps/kechat/models/chattype/db.go` 的 `chattype.InitDB` 已把 `&CozeModelInstance{}` 迁到 `dbutil.Chat()`，无需再单独建库。
  - 从所有 `config.yaml.example` 删除 `coze` 连接键。
- `apps/keinit/cmd/mysql.go`：删除 coze 连接探测、coze SQL 目录参数与调用；只保留主库初始化。
- 删除 `--coze-sql-dir` 参数。
- 删除 `apps/keinit` 中只服务 workflow 静态资源的 `CreateCozeBucket` / `UploadCozeFile` 及 `coze_static` 引用；bucket 创建只保留 `corekg-bucket`。

### 验收

- `grep -rn "apps/workflow\|wfstartup\|wfconf" --include=*.go apps pkgs` 为空。
- `grep -rn "opencoze\|coze-static" docker-compose.yml scripts Makefile apps/keinit` 为空（历史 docs 除外）。
- `go build ./...` 通过。

## 5. 连接层

### 5.1 驱动注册

yg-go 的 `dbtools` 用全局 scheme 注册表。新增一个小包，不 fork 依赖：

`pkgs/utils/dbutil/postgresdrv/postgres.go`

```go
package postgresdrv

import (
	dbtools "github.com/ygpkg/yg-go/dbtools/v2"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

func init() {
	dbtools.Register("postgres", func(dsn string) (gorm.Dialector, error) {
		return postgres.Open(dsn), nil
	})
	dbtools.Register("postgresql", func(dsn string) (gorm.Dialector, error) {
		return postgres.Open(dsn), nil
	})
}
```

- 在 `pkgs/utils/dbutil` 里 blank import 该包（`_ ".../postgresdrv"`），保证所有通过 `dbutil` 打开 DB 的代码都已注册。
- 保留 `_ "github.com/ygpkg/yg-go/dbtools/v2/mysqldrv"`：租户 MySQL 与测试仍需要 `mysql://`。
- 直接 import `dbtools` 且不 import `dbutil` 的少数包，逐个补 blank import；以 `grep -rn "dbtools.InitMultiDBConn\|dbtools.Open"` 的结果为准。

### 5.2 依赖

- `go.mod` 增加 `gorm.io/driver/postgres`（选 v1.5.11，依赖 `pgx/v5`，与当前 `gorm.io/gorm v1.30.1` 兼容）。
- 执行 `go mod tidy && go mod vendor`，提交 `go.mod`、`go.sum`、`vendor/`。

### 5.3 vendor 内 MySQL 类型补丁

`apps/keinit/cmd/init.go:57` 调用 `storage.InitDB(db)`，会对 vendor 里的 `github.com/ygpkg/yg-go/storage.FileInfo` 做 `AutoMigrate`。该模型有 2 处 `type:datetime`（`vendor/github.com/ygpkg/yg-go/storage/fileinfo.go`），PG 下建表会失败。

- 本次直接 patch vendor 文件：`type:datetime` → `type:timestamptz`。
- 风险：任何一次 `go mod vendor` 都会覆盖该补丁。缓解：
  - 在 `Makefile`/CI 或 README 记录“`go mod vendor` 后需重打 vendor 补丁”；
  - 长期方案是升级 yg-go 上游改成 `timestamptz`（见 §14，需裁决）。
- 验收：`grep -rn "type:datetime" vendor/ apps/ pkgs/` 为空（`types` 注解等非 tag 文本除外）。


### 5.4 DSN

```text
postgres://corekg:123456@localhost:5434/corekg?sslmode=disable&TimeZone=Asia/Shanghai
```

- 本地 `sslmode=disable`；生产按部署要求配置。
- `TimeZone=Asia/Shanghai` 保持现有“本地时间”语义，避免日期边界偏移。
- 四个逻辑连接名（`core`/`account`/`chat`/`knownow`）保持现状，都指向同一个 `corekg` 库；不拆 schema。

## 6. 模型 tag 转换

涉及 `apps/*/models`、`pkgs/*` 下约 45 个文件、834 处 `type:` 与 18 处未加引号的字符串默认值。改法是机械替换 + 抽查，不做抽象。

### 6.1 类型映射

| MySQL tag | 改为 | 说明 |
|---|---|---|
| `bigint` | 不变 | GORM 识别为 Int，size 64 → `bigint` |
| `bigint unsigned` | `bigint` | PG 无 unsigned |
| `int unsigned` | `bigint` | 保留 `uint` 的取值范围 |
| `tinyint unsigned` | `smallint` | |
| `int` | `integer` | 避免 Go `int` 的 size=64 被推断成 `bigint` |
| `int(11)` | `integer` | |
| `tinyint` / `tinyint(1)` / `tinyint unsigned` | `smallint` | `types.Bool` 是 int32 三态（-1/1/2），**不能**改成 `boolean` |
| `longtext` / `mediumtext` / `tinytext` | `text` | |
| `text` / `varchar(n)` | 不变 | |
| `datetime` | `timestamptz` | |
| `datetime(3)` | `timestamptz(3)` | |
| `timestamp` | `timestamptz` | |
| `date` | 不变 | |
| `json` | `jsonb` | 7 处 |
| `blob` / `longblob` | `bytea` | |
| `double` | `double precision` | |
| `decimal(p,s)` | 不变 | PG 接受 `decimal` 别名 |
| `boolean` | 不变 | |

### 6.2 默认值与约束

- 未加引号的字符串默认值必须加引号（18 处），例如：
  - `default:article` → `default:'article'`
  - `default:pending` → `default:'pending'`
  - `default:company` → `default:'company'`
  - 原因：GORM 只对 bool/int/uint/float/time 解析 `DefaultValueInterface`；字符串默认值会原样拼成 `DEFAULT article`，PG 报错。
- `default false` / `default:false` 保留。
- `default:-1` 保留（`smallint` 合法）。
- 删除 `ON UPDATE CURRENT_TIMESTAMP(3)`（`apps/keapp/models/web/crawl_task.go:28`）。PG 不支持，`updated_at` 由 GORM 维护。
- `default CURRENT_TIMESTAMP` / `default:CURRENT_TIMESTAMP(3)` 保留，PG 支持。
- `comment:` tag 保留；GORM postgres migrator 会生成 `COMMENT ON COLUMN`。
- `autoIncrement` 保留。显式 `ID uint` + `autoIncrement` 会生成 `bigserial`；`gorm.Model` 同理。
- 唯一索引名、复合索引名保持；PG 标识符上限 63，现有名称均未超限。

### 6.3 不改的部分

- 自定义类型 `types.UintArray`、`types.StringArray`、`types.Bool` 的持久化格式（text/varchar/int32）不变。
- `types.UintArray` 底层是 `string`，存的是 JSON 数组（如 `[12,13]`），**不是**逗号分隔串；`types.StringArray` 同理（见 §7 的 `FIND_IN_SET` 说明）。
- `gorm.Model` 的 `DeletedAt` 软删除语义不变。
- 模型层 DAO/查询结构不变，除非 §7 列出的 SQL。

## 7. MySQL 专有 SQL 修正

### 7.1 函数/语法替换

| 位置 | 现状 | 改为 |
|---|---|---|
| `apps/kecore/models/forest/forest.go:946` | `FIND_IN_SET(?, f.manager_ids) > 0` | `f.manager_ids::jsonb @> to_jsonb(?::bigint)`（见 7.3，已定为修复） |
| `apps/kesearch/models/globalsearch/forest.go:87-89` | 同上（两处） | 同上 |
| `apps/kesearch/models/globalsearch/forest.go:77` | `name REGEXP ?` | `name ~* ?` |
| `apps/kesearch/models/globalsearch/agent.go:119` | `show_name REGEXP ?` / `description REGEXP ?` | `~*` |
| `apps/account/models/user/customer.go:401` | `IF(u.password IS NOT NULL AND u.password != '',1,0)` | `CASE WHEN ... THEN 1 ELSE 0 END` |
| `apps/kecore/models/forest/file_crud.go:446` | `DATE_SUB(NOW(), INTERVAL n DAY)` | 在 Go 里算 `cutoff := time.Now().AddDate(0,0,-n)`，`created_at >= ?` |
| 用户可见的名称/标题搜索 | `LIKE ?` | `ILIKE ?` |

`LIKE` → `ILIKE` 的范围：仅“用户输入用于模糊搜索”的条件，例如 `forest.name`、`file.name`、`tag.name`、`article.title`、`project.name`、`graph.name`、`keywords.word`、`api_key.name`。内部 `parent_ids LIKE` 等大小写无关的条件保持 `LIKE`。

明确接受的行为变化：

- `=` 与唯一索引从“大小写不敏感”变为“大小写敏感”。全新数据无冲突风险；`identify` 是 UUID/随机串，`api_key` 是密钥，均应按原样匹配。
- `ORDER BY` 排序规则变化。中文排序结果可能与 MySQL 不完全一致，不视为缺陷。
- 不引入 `citext`，避免额外扩展依赖。

### 7.2 保留字与标识符引用（raw SQL 审计）

`user`、`group` 在 PG 是保留/半保留字，在 MySQL 靠反引号或默认宽松也能写。凡是 raw SQL（`Where`/`Joins`/`Select`/`Order` 字符串、种子 SQL）里作为表名/列名出现的，逐个处理：

- `apps/account/models/user/customer.go:124` `JOIN user_identification uin ON uin.user_id = user.id` → `JOIN "user" uin ... ON uin.user_id = "user".id`（表名带双引号，列名中 `user_id` 不是保留字，不用引）。
- `apps/account/models/user/customer.go:404` `LEFT JOIN user u ON ui.user_id = u.id` → `LEFT JOIN "user" u ON ui.user_id = u.id`（有别名 `u` 后，`u.xxx` 全用别名，不再裸写 `user.`）。
- `pkgs/platform/company/companyemployee.go:135` `LEFT JOIN user on ...` → `LEFT JOIN "user" on ...`。
- `pkgs/platform/company/companyemployee.go:147,180` `user.name` → `"user".name`（或加别名后统一别名）。
- `apps/account/models/employee/setting.go:33` `Where("group = ?", ...)` → `Where("\"group\" = ?", ...)`。
- 种子 `scripts/postgres/v1.0_2__insert_account.sql` 的 `INSERT INTO user (...)`、`INSERT INTO user_identification` 等所有裸标识符改为双引号（见 §8.3）。
- 存量 SELECT 里若有 `group by`/`order by group` 之类，同样按列名加引号；`GROUP BY` 关键字不受影响。

验收：`grep -rnE '(JOIN|FROM|INTO|UPDATE|TABLE) +user\b'` 与 `"\bgroup *=" ` 结果为零（仅保留已加引号的写法）。

### 7.3 `manager_ids` 语义（已决定：修复）

`types.UintArray` 存的是 JSON 数组字符串（如 `[12,13]`），而现有 `FIND_IN_SET(?, f.manager_ids)` 是“逗号分隔串包含”，对 JSON 串**本就恒假**——即 MySQL 下该条件当前不生效。

**决定：修成真正生效**，改为：

```sql
f.manager_ids::jsonb @> to_jsonb(?::bigint)
```

- 保留字段类型 `varchar(256)` 与 `types.UintArray` 不变，只在查询处 cast，避免 jsonb → `string` 的扫描风险，diff 最小。
- 这是修复既有 bug，会**扩大**管理者的知识库可见范围（此前被漏掉）。发布说明需注明。
- `manager_ids` 为 `NULL` 时 `NULL @> ...` 结果为 NULL（等同 false），安全。
- 若后续有人写入非 JSON 内容，cast 会报错；当前唯一写入方是 `forest_member.go` 用 `types.NewUintArray`，格式可信。

## 8. 种子与初始化脚本

### 8.1 目录与命名

- `scripts/mysql/` → `scripts/postgres/`（3 个 `.sql`：`v1.0_1__insert_chat.sql`、`v1.0_2__insert_account.sql`、`v1.0_3__insert_setting.sql`；另有 `variable.sqltpl`，处理见 §8.2）。
- `scripts/archive/mysql*` 是历史归档，保持不动。
- `apps/keinit/models/mysql/` → `apps/keinit/models/dbinit/`，包名 `dbinit`。
  - `InitMysqlData` → `InitDBData`。
  - 更新 `apps/keinit/models/es/execute.go` 的 import。
- CLI 主命令 `init-mysql` → `init-db`；保留 `init-mysql` 作为隐藏别名，避免外部部署脚本（corekg-chart）立即失效。
- 执行记录表 `yg_init_exec_recourd` 名称不变（它是表名，不因迁移改名）。

### 8.2 变量注入

现状：`variable.sqltpl` 用 MySQL 会话变量 `SET @yg_*`，后续 `.sql` 引用 `@yg_*`；`.sqltpl` 由 `text/template` 渲染后执行。PG 没有会话变量。

改为 **token 字符串替换**，不用 `text/template`：

- 种子 `.sql` 里的变量引用保持原样 `@yg_XXX`（不改写成 `{{ }}`）。
- 删除 `variable.sqltpl` 与 `ExecuteVariableTpl`/`ListVariableTplFiles` 的 `.sqltpl` 执行路径。
- 在 `dbinit` 里构造 `strings.NewReplacer`，把每个 `@yg_XXX` 替换为**已加单引号并转义**的字面量（`'` → `''`）。
- 替换在 `ExecuteSQLFile` 读入内容之后、`parseSQLReader` 之前做：`content = replacer.Replace(content)`。
- `strings.NewReplacer` 按参数顺序取首个匹配，**必须长键在前**：`@yg_LLM_MODEL_URL`、`@yg_LLM_MODEL_SHOWNAME`、`@yg_LLM_MODEL_APIKEY` 在 `@yg_LLM_MODEL` 之前。
- `ADMIN_PASSWORD_HASH`：Go 侧在值为空时用 `bcrypt` 计算默认密码 `admin123456` 的哈希再注入（原先写在 `variable.sqltpl` 的 `if/else` 里）。
- 为什么不用 `text/template`：种子内容含大量 `{{input1}}`（chat_agent_version 的 prompt 模板），`text/template` 会把它们当动作解析并报错。token 替换只认 `@yg_` 前缀，天然不冲突。
- 为什么保留 `@yg_` 写法：`.sql` 的变量引用一处都不用改，diff 更小；替换发生在解析前，PG 看不到 `@`。

### 8.3 PG 语法改写

- 删除全部 `SET NAMES utf8mb4` 与反引号。
- `NOW()`、`CONCAT()` 在 PG 可用，保留。
- `SUBSTRING_INDEX(@yg_BASE_HOST, '://', -1)` 改写为 PG `split_part(@yg_BASE_HOST, '://', 2)`。
- 字符串中的 `\r\n`、`\n` 改为 `E'\r\n'`、`E'\n'`（PG 默认 `standard_conforming_strings=on`，普通字符串里的反斜杠是字面量，会写入 `\n` 两个字符而非换行）。凡原文使用 `\\n`/`\\r\\n` 的 `v1.0_3__insert_setting.sql` 需逐条确认并加 `E` 前缀；E 字符串里的单引号仍写 `''`。
- 种子 SQL 中所有表名、列名加双引号，尤其保留字：
  - `INSERT INTO "user" ("id", ...) VALUES ...`
  - `INSERT INTO "user_identification" ...`
  - `INSERT INTO "chat_agent" ...` / `"chat_agent_version"` / `"chat_model"` / `"account_api_key"` 等。
  - `"group"` 若出现在列名中同样加引号。
- `SELECT id INTO @agent_id FROM ...` 改写为 CTE 数据修改语句（PG 无会话变量，`$1` 也不能跨语句复用）。每个“建 agent → 建 version → 回填 version”块合成一条语句：
  ```sql
  WITH a AS (
    INSERT INTO "chat_agent" ("uin", ..., "name", ...)
    VALUES (0, ..., 'sys_agent_user_query_rewrite', ...)
    RETURNING "id"
  ), v AS (
    INSERT INTO "chat_agent_version" (..., "agent_id", ...)
    SELECT ..., a."id", ... FROM a
    RETURNING "id"
  )
  UPDATE "chat_agent" SET "version" = v."id" FROM a, v WHERE "chat_agent"."id" = a."id";
  ```
  对应 `v1.0_1__insert_chat.sql` 三处（简中/繁中/英文）。
- 显式 ID 的 `INSERT` 之后追加序列校准：
  ```sql
  SELECT setval(pg_get_serial_sequence('chat_agent', 'id'),
                COALESCE((SELECT MAX(id) FROM chat_agent), 1), true);
  ```
  涉及 `chat_agent`、`chat_agent_version`、`chat_model`、`account_api_key`、`account_privilege`、`account_api_key_privilege` 等所有带显式 ID 的表。
- `init_exec_recourd` 由 `AutoMigrate` 创建，序列由 GORM 管理，无需手工处理。

### 8.4 执行器限制

`apps/keinit/models/dbinit/sql_script.go` 的 `parseSQLReader` 按行拼接、按 `;` 切分。PG 的 `DO $$ ... $$;`、函数体、`$$` 引用会切错。

- 本次种子脚本不使用上述语法。
- 在 `parseSQLReader` 注释中记录：`shortcut: 不支持 $$ 块与函数体，出现时改用完整文件 Exec 或 pgx simple protocol`。

## 9. 配置与本地基础设施

### 9.1 配置示例（11 个文件）

将 `database_conns` 中的 `mysql://...` 改为 `postgres://...`，并删除 `coze` 键：

- `apps/account/conf/test/config.yaml.example`
- `apps/corekg/conf/test/config.yaml.example`
- `apps/keapi/conf/test/config.yaml.example`
- `apps/keapp/conf/test/config.yaml.example`
- `apps/kechat/conf/test/config.yaml.example`
- `apps/kecore/conf/test/config.yaml.example`
- `apps/keinit/conf/test/config.yaml.example`
- `apps/keinit/conf/docker/config.yaml.example`
- `apps/kesale/conf/test/config.yaml.example`
- `apps/kesearch/conf/test/config.yaml.example`
- `apps/ketask/conf/test/config.yaml.example`

### 9.2 docker-compose

控制面数据库换 `postgres`；**租户数据面仍保留一个 MySQL 服务**（Excel Forest 动态库、DB Knowledge、`mysqlplugin` 依赖它）。

- 新增 `postgres` 服务：
  ```yaml
  postgres:
    image: postgres:16-alpine   # 生产改用内部镜像
    container_name: corekg-postgres
    restart: unless-stopped
    environment:
      POSTGRES_DB: corekg
      POSTGRES_USER: corekg
      POSTGRES_PASSWORD: 123456
    ports:
      - "5434:5432"
    volumes:
      - postgres_data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U corekg -d corekg"]
      interval: 5s
      timeout: 5s
      retries: 20
  ```
- 原 `mysql` 服务改名为 `mysql-tenant`（仍用原镜像），仅服务租户数据面：
  - 去掉 `MYSQL_EXTRA_DATABASES: opencoze` 与 `scripts/mysql-docker-init.sh` 挂载；该脚本只创建 opencoze，随之删除。
  - 控制面服务**不**依赖它，避免把租户库变成启动硬依赖。
  - 宿主端口保持 `3308:3306`，供用户在 DB 设置里填写 `127.0.0.1:3308`。
- 所有控制面 `depends_on: mysql` 改为 `postgres`（corekg、keinit、doc2pdf、description 等）。
- `mysql_data` 卷保留给 `mysql-tenant`；新增 `postgres_data` 卷。
- 本地端口沿用“默认端口 +2”约定：`5434:5432`。
- `keinit` 的 `command` 去掉 `--coze-sql-dir`；**保持默认参数（完整 `mainRun`：建表 + ES 索引 + bucket + 设置 + 模型）**，不要改成只跑 `init-db`。`init-db` 是给外部部署脚本用的显式命令，compose 仍走完整初始化。
- 顶部注释同步：移除 opencoze/coze-static/workflow 描述，说明 `mysql-tenant` 仅用于租户数据面。


### 9.3 其他脚本 / 文档

- `Makefile`：`dev-mysql` → `dev-postgres`（`docker compose up -d postgres`）。
- `scripts/dev-up.sh`：`mysql` → `postgres`，端口 `3308` → `5434`。
- `docs/V2/V2_本地开发.md`、`docs/V2/V2_本地配置检查清单.md`、`README.md`、`AGENTS.md` 中的 MySQL 描述与 DSN 改为 PG。
- `docs/V2/V2_CoreKG代码与服务依赖分析.md`、`docs/V2/V2_CoreKG服务依赖下线分析.md` 是历史分析快照，保持原样，不追改。

## 10. 测试

- 测试本身非隔离（加载真实配置、连真实中间件）。本次只要求：
  - 所有 `_test.go` 继续编译。
  - 把测试内 `mysql://...` DSN 机械替换为 `postgres://...`，避免后续误导。
  - 不新增依赖外部 PG 的必跑测试。
- 新增一个轻量自检（不依赖网络）：
  - `pkgs/utils/dbutil/postgresdrv` 的注册测试：断言 `dbtools` 能识别 `postgres` scheme。
  - 模型 tag 检查：一个 `go test` 断言业务模型 tag 中不再出现 `unsigned`、`longtext`、`mediumtext`、`type:datetime`（普通反射遍历已知模型列表，或一个脚本 + CI 可选执行）。
  - vendor 检查：`go test` 或脚本断言 `vendor/github.com/ygpkg/yg-go/storage/fileinfo.go` 无 `type:datetime`。

## 11. 验证清单

按顺序执行，全部通过才可交付：

1. `go build ./...`
2. `make local APP=corekg`（及 account/keapi/kecore/kechat/keapp/kesale/kesearch/ketask/keinit）
3. `docker compose up -d postgres`，`pg_isready` 通过。
4. `./bundles/keinit -c ... init-db`：
   - `AutoMigrate` 全表成功（含 vendor `FileInfo`）；
   - 种子脚本全部执行且 `yg_init_exec_recourd` 全部 success；
   - 三个 `chat_agent` 的 `version` 均被回填且等于各自最新 `chat_agent_version.id`；
   - 二次执行幂等（跳过已执行脚本）。
5. PG 内检查：
   - `\dt` 无 `agent_*`、`workflow_*` 等 coze 表；
   - `\d chat_agent` 等表显示 `bigint`/`timestamptz`/`jsonb`/`smallint`；
   - `SELECT last_value FROM chat_agent_id_seq` 大于 `MAX(id)`；
   - `SELECT prompt_template FROM chat_agent_version LIMIT 1` 含真实换行（不是字面 `\n`）。
6. 启动 `corekg`，冒烟：登录、知识库列表、文件上传/解析、Chat 一次问答、全局搜索、管理后台设置读写。
7. 租户 MySQL 冒烟：Excel Forest 建库、DB Knowledge 连接与对话仍走 `mysql-tenant`。
8. `grep` 校验：业务代码与种子 SQL 中无 `FIND_IN_SET`、`DATE_SUB(`、`REGEXP`、`IF(`（SQL 语境）、`ON DUPLICATE KEY`；
   - 无未加引号的保留字：`(JOIN|FROM|INTO|UPDATE) +user\b`、`group *=`（SQL 语境）；
   - `grep -rn "type:datetime\|unsigned\|longtext\|mediumtext" apps pkgs vendor/github.com/ygpkg/yg-go/storage` 为空。

## 12. 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| 字符串默认值漏加引号 | `AutoMigrate` 失败 | 全仓 grep `default:[A-Za-z]` 逐条核对；建表验证 |
| `tinyint(1)` 误改为 `boolean` | `types.Bool` 的 -1/2 三态丢失 | 统一映射为 `smallint`，不改 Go 类型 |
| 保留字未加引号 | 建表/种子 SQL/查询报 `syntax error at or near "user"` | §7.2 逐处审计 + §11 的 grep 校验 |
| vendor `fileinfo.go` 的 `type:datetime` 被覆盖 | `go mod vendor` 后 keinit 建表失败 | §5.3 补丁 + README 记录 + vendor 检查；长期升级 yg-go |
| `$1`/会话变量跨语句 | 种子 `SELECT INTO @var` 无法翻译 | 改写为 CTE 数据修改语句（§8.3） |
| `text/template` 误吞 `{{input1}}` | 种子渲染报错/内容被改 | 改用 `strings.NewReplacer` token 替换（§8.2），长键优先 |
| 反斜杠转义语义变化 | prompt/设置写入字面 `\n` | 使用 `E'...'`；验收查询断言含真实换行 |
| 大小写语义变化 | 搜索/唯一约束行为变化 | 用户搜索改 `ILIKE`；唯一键字段本身为 UUID/密钥；写进发布说明 |
| 时区处理不一致 | 日期统计偏移 | 统一 `timestamptz` + `TimeZone=Asia/Shanghai`；唯一日期过滤已在 Go 侧计算 |
| 种子显式 ID 后序列未推进 | 运行期插入主键冲突 | 每个显式 ID 表补 `setval` |
| `parseSQLReader` 切分错误 | 复杂 PG 脚本执行失败 | 本次脚本规避 `$$`；代码注释记录限制 |
| 索引名/长度限制 | 建索引失败 | 现有名称均 < 63；>`varchar(511)` 的索引列需人工确认（当前只有非索引字段使用长 varchar） |
| `manager_ids` 过滤语义变化 | 修复后管理者可见范围变大（原逻辑恒假） | 已决定修复（§7.3）；发布说明注明 |
| 删除 workflow 破坏未知调用方 | 构建/部署失败 | 全仓 import 检查；corekg 是唯一调用方；chart 不在仓库内，需同步运维 |
| 新增 `postgres` 驱动依赖 | vendor 构建失败 | `go mod tidy && go mod vendor` 后提交；CI 用 vendor 模式验证 |

## 13. 交付顺序

一个分支，三个可独立回滚的 commit：

1. **chore: remove workflow app and opencoze dependency**
   - 删除代码/前端/脚本/编排；折叠 `model_instance` 到 chat 库；删除 `CreateCozeBucket`/`UploadCozeFile`/`coze-static-loader`；`go build ./...` 通过。
2. **feat: switch database layer to postgres**
   - 驱动注册、`go.mod`/vendor（含 §5.3 vendor 补丁）、模型 tag、SQL 修正（含 §7.2 保留字）。
3. **chore: convert seed scripts, config and local infra to postgres**
   - 种子脚本（token 替换、CTE、`E'...'`、`setval`）、配置示例、compose（含 `mysql-tenant`）、Makefile、dev-up、文档。

顺序理由：先删 workflow 缩小第二步的改动面；第二步不改脚本/配置也能编译；第三步只做数据与运维面。

## 14. 已决定 / 仍需确认

已决定（本轮）：

1. `manager_ids` 修复为真正生效（§7.3）；保留 `varchar(256)` + 查询时 cast。
2. `FileInfo` 采用 patch vendor 并记录（§5.3）。
3. **kechat 外部 Coze**：保留 `coze_url` 外部客户端与 `model_instance` 表；只移除仓库内 workflow server，`dbutil.Coze()` 折叠到 `Chat()` 同库。

仍需确认（不阻塞设计，实现前/部署时）：

4. PG 镜像的具体来源（公网 `postgres:16-alpine` vs 内部镜像仓库）与生产版本（15/16/17）。
5. 生产 DSN 的 `sslmode` 与 TLS 证书配置。
6. `init-mysql` 兼容别名保留多久。
7. 测试 DSN 是否统一替换，还是仅保留可编译。
8. 是否需要为本仓库的 corekg-chart（不在本仓库）同步修改部署参数；需要运维确认。
