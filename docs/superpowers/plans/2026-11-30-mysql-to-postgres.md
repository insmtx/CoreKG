# MySQL → PostgreSQL 迁移实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 删除 workflow/coze 内嵌服务，把 CoreKG 全部控制面数据库从 MySQL 单栈直换到 PostgreSQL（含建表、种子数据、本地编排），租户 MySQL 数据面保持不变。

**Architecture:** 先删 workflow 缩小改动面；再注册 `postgres` 驱动、把模型 tag 逐处改成 PG 类型、修 raw SQL；最后改种子脚本/配置/compose。全新部署，不做数据迁移、不做 MySQL 回退。

**Tech Stack:** Go 1.24、GORM v1.30.1、`gorm.io/driver/postgres` v1.5.11（pgx/v5）、PostgreSQL 16、Docker Compose。

**Spec:** `docs/superpowers/specs/2026-11-30-mysql-to-postgres-design.md`

## Global Constraints

- Go module：`github.com/insmtx/corekg`；构建走 vendor 模式。
- 唯一新增依赖：`gorm.io/driver/postgres@v1.5.11`；改依赖后必须 `go mod tidy && go mod vendor` 并提交 `vendor/`。
- 全新部署，无存量数据；不做 MySQL 回退/双栈；租户 MySQL（Excel Forest、DB Knowledge、`mysqlplugin`）不动。
- 控制面 DSN：`postgres://corekg:123456@localhost:5434/corekg?sslmode=disable&TimeZone=Asia/Shanghai`（docker 内 host 为 `postgres:5432`）。删除 `charset`/`parseTime`/`loc` 参数（pgx 会当 GUC 发送并报错）。
- 类型映射：`bigint unsigned`/`int unsigned`→`bigint`；`tinyint*`→`smallint`（`types.Bool` 是三态 -1/1/2）；`int`/`int(n)`→`integer`；`longtext`/`mediumtext`/`tinytext`→`text`；`datetime*`/`timestamp*`→`timestamptz*`；`json`→`jsonb`；`blob`/`longblob`→`bytea`；`double`→`double precision`；`float`、`varchar(n)`、`decimal(p,s)`、`date` 不变。
- 字符串默认值加单引号；删除 `ON UPDATE CURRENT_TIMESTAMP(3)`。
- 不引 `citext`/`pgvector`；不改 API 契约、不重新生成 swagger。
- 提交信息使用 conventional commits；每个 Task 末尾单独提交。

## Review Focus

1. 种子 SQL 的反斜杠与 `{{inputN}}`：prompt 必须保留真实换行、JSON 必须合法、`{{input1}}` 原样入库。写错会静默污染聊天模板。
2. `user`/`group` 等保留字在 raw SQL/种子 SQL 中未加双引号：会直接 `syntax error at or near "user"`。
3. 显式 ID 的种子数据后未 `setval`：运行期首次插入主键冲突。
4. `vendor/.../storage/fileinfo.go` 的 `type:datetime`：`go mod vendor` 会覆盖补丁，keinit 建表失败。
5. `manager_ids` 从恒假改为 `jsonb @>` 生效：管理者可见范围变大；`NULL` 与非法 JSON 的处理要正确。

---

### Task 1: 删除 workflow 应用与 corekg 内嵌启动

**Files:**
- Delete: `apps/workflow/`（整个目录）
- Delete: `frontend/workflow/`（整个目录）
- Delete: `scripts/mysqlcoze/`（整个目录）
- Modify: `apps/corekg/cmd/main.go:20,181-223`
- Modify: `apps/corekg/cmd/init.go:7,87-110`
- Modify: `apps/corekg/conf/test/config.yaml.example`（删除 `workflow:` 段，约 20-80 行）

**Interfaces:**
- Consumes: 无
- Produces: `apps/corekg` 不再引用 `apps/workflow`；后续 Task 只需处理 keinit/coze 数据面。

- [ ] **Step 1: 删除目录**

```bash
git rm -r apps/workflow frontend/workflow scripts/mysqlcoze
```

- [ ] **Step 2: 清理 corekg 启动接线**

`apps/corekg/cmd/main.go`：
- 删除 import `wfstartup "github.com/insmtx/corekg/apps/workflow/startup"`。
- 删除 `maybeStartWorkflow(ctx, configFile)` 调用及其上方 3 行注释。
- 删除函数 `maybeStartWorkflow`（文件末尾整段）。

`apps/corekg/cmd/init.go`：
- 删除 import `wfconf "github.com/insmtx/corekg/apps/workflow/conf"`。
- 删除函数 `loadWorkflowConfig` 及其注释。
- 若 `ygconfig` 仅被该函数使用，删除 `ygconfig "github.com/ygpkg/yg-go/config"` alias import（保留实际被使用的 `config` import）。

- [ ] **Step 3: 删除 corekg 配置示例里的 workflow 段**

`apps/corekg/conf/test/config.yaml.example`：删除 `workflow:` 整个 YAML 段（`enabled` 到 `storage.tos/s3` 等），保留 `main`、`redis` 及其后配置。

- [ ] **Step 4: 验证**

Run:
```bash
grep -rn "apps/workflow\|wfstartup\|wfconf" --include=*.go apps pkgs
go build ./apps/corekg/...
```
Expected: grep 无输出；build 通过。

- [ ] **Step 5: Commit**

```bash
git add -A apps/corekg apps/workflow frontend scripts
git commit -m "chore: remove workflow app and embedded coze server"
```

---

### Task 2: 移除 repo 内 coze 数据面耦合

**Files:**
- Modify: `pkgs/utils/dbutil/mysql.go:67-69`（`Coze()` → `return Chat()`）
- Modify: `apps/keinit/cmd/main.go`（删 `cozeSqlDir` 变量、删 `CreateCozeBucket` 循环）
- Modify: `apps/keinit/cmd/mysql.go`（删 coze 连接探测、coze 初始化、`--coze-sql-dir`）
- Modify: `apps/keinit/models/minio/*.go`（删 `CreateCozeBucket`、`UploadCozeFile`）
- Modify: `apps/keinit/script/Dockerfile:29-30`（只 COPY `scripts/mysql`，删 mysqlcoze 行）
- Modify: `docker-compose.yml`（删 `coze-static-loader`、`coze_static` 卷及 `keinit` 的挂载/依赖、`opencoze` 相关注释和 `MYSQL_EXTRA_DATABASES`）
- Delete: `scripts/mysql-docker-init.sh`

**Interfaces:**
- Consumes: Task 1 已删除 workflow。
- Produces: `dbutil.Coze()` 返回 chat 库连接（调用点无需改）；keinit 只初始化主库。

- [ ] **Step 1: 折叠 Coze 连接**

`pkgs/utils/dbutil/mysql.go`：
```go
// Coze 兼容旧调用；workflow 移除后 model_instance 与 chat 同库。
func Coze() *gorm.DB {
	return Chat()
}
```

- [ ] **Step 2: 清理 keinit coze 初始化**

`apps/keinit/cmd/main.go`：
- 删除 `cozeSqlDir` 包级变量。
- 删除 `mainRun` 中 `for i := 0; i < minioRedo; i++ { err = minio.CreateCozeBucket(...) }` 整个循环。

`apps/keinit/cmd/mysql.go`：
- `initMysqlEnvCmd`：删除 `cmd.Flags().StringVarP(&cozeSqlDir, "coze-sql-dir", ...)`。
- `initMysqlEnv`：删除 `mysql.CheckConnect(dbutil.Coze())` 分支；删除 `mysql.InitMysqlData(ctx, dbutil.Coze(), cozeSqlDir, envs)` 调用。
- 删除不再使用的 `dbutil` import。

- [ ] **Step 3: 删除 coze bucket 上传**

`apps/keinit/models/minio/*.go`：删除 `CreateCozeBucket` 与 `UploadCozeFile` 两个函数；保留 `CreateBucket` 与 `CreateKeepFile`。删除因函数删除而不再使用的 import。

- [ ] **Step 4: 编排与镜像清理**

`apps/keinit/script/Dockerfile`：删除 `COPY ./scripts/mysqlcoze /app/scripts/mysqlcoze`。

`docker-compose.yml`：
- 删除 `coze-static-loader` 服务与 `coze_static:` 卷声明。
- `keinit` 删除 `- coze_static:/app/scripts/minio:ro` 挂载与 `coze-static-loader: condition: service_completed_successfully` 依赖。
- `mysql` 服务删除 `MYSQL_EXTRA_DATABASES: opencoze` 与 `./scripts/mysql-docker-init.sh` 挂载；该服务在 Task 11 改名为 `mysql-tenant`（本任务先保留名字）。
- 顶部注释删除 opencoze/coze-static 相关句子。

```bash
git rm scripts/mysql-docker-init.sh
```

- [ ] **Step 5: 验证**

Run:
```bash
grep -rn "CreateCozeBucket\|UploadCozeFile\|cozeSqlDir\|coze-static-loader\|opencoze" apps/keinit docker-compose.yml pkgs/utils/dbutil
go build ./...
```
Expected: grep 无输出；build 通过。

- [ ] **Step 6: Commit**

```bash
git add -A apps/keinit pkgs/utils/dbutil docker-compose.yml scripts
git commit -m "chore: fold coze model_instance into chat db and drop coze init"
```

---

### Task 3: 注册 postgres 驱动并加入依赖

**Files:**
- Create: `pkgs/utils/dbutil/postgresdrv/postgres.go`
- Test: `pkgs/utils/dbutil/postgresdrv/postgres_test.go`
- Modify: `pkgs/utils/dbutil/mysql.go:1-8`（blank import）
- Modify: `apps/ketask/cmd/flags.go`（blank import）
- Modify: `go.mod`、`go.sum`、`vendor/`

**Interfaces:**
- Produces: `dbtools.Register("postgres", factory)`；所有 import `pkgs/utils/dbutil` 的包可用 `postgres://`；`apps/ketask/cmd` 也可用。

- [ ] **Step 1: 写失败的注册测试**

`pkgs/utils/dbutil/postgresdrv/postgres_test.go`：
```go
package postgresdrv

import (
	"strings"
	"testing"

	dbtools "github.com/ygpkg/yg-go/dbtools/v2"
)

func TestPostgresSchemeRegistered(t *testing.T) {
	_, err := dbtools.Open("postgres://u:p@127.0.0.1:1/db?sslmode=disable&connect_timeout=1")
	if err == nil {
		t.Fatal("expected connection error to unreachable host")
	}
	if strings.Contains(err.Error(), "unsupported db scheme") {
		t.Fatalf("postgres scheme not registered: %v", err)
	}
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `go test ./pkgs/utils/dbutil/postgresdrv/ -run TestPostgresSchemeRegistered -v`
Expected: FAIL，`unsupported db scheme "postgres"`（或包不存在）。

- [ ] **Step 3: 实现驱动注册包**

`pkgs/utils/dbutil/postgresdrv/postgres.go`：
```go
package postgresdrv

import (
	dbtools "github.com/ygpkg/yg-go/dbtools/v2"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
)

func init() {
	f := func(dsn string) (gorm.Dialector, error) { return postgres.Open(dsn), nil }
	dbtools.Register("postgres", f)
	dbtools.Register("postgresql", f)
}
```

- [ ] **Step 4: 加依赖并生成 vendor**

```bash
go get gorm.io/driver/postgres@v1.5.11
go mod tidy
go mod vendor
```
（这是本仓库唯一允许改依赖的入口。）

- [ ] **Step 5: 在 dbutil 与 ketask 中注册**

`pkgs/utils/dbutil/mysql.go` import 块加：
```go
_ "github.com/insmtx/corekg/pkgs/utils/dbutil/postgresdrv"
```
保留 `_ ".../mysqldrv"`。

`apps/ketask/cmd/flags.go` import 块加同样的 blank import（该文件直接用 `dbtools.InitMultiDBConn` 且不 import `dbutil`）。

- [ ] **Step 6: 运行测试确认通过**

Run: `go test ./pkgs/utils/dbutil/postgresdrv/ -run TestPostgresSchemeRegistered -v`
Expected: PASS。

- [ ] **Step 7: Commit**

```bash
git add go.mod go.sum vendor pkgs/utils/dbutil apps/ketask/cmd/flags.go
git commit -m "feat: register postgres gorm driver"
```

---

### Task 4: patch vendor FileInfo 并加守卫测试

**Files:**
- Modify: `vendor/github.com/ygpkg/yg-go/storage/fileinfo.go:77-78`
- Test: `pkgs/utils/dbutil/pgtags_test.go`（本任务先建文件，Task 5-7 继续用它）

**Interfaces:**
- Consumes: Task 3 的 vendor。
- Produces: `repoRoot(t)` 测试辅助；`TestNoMySQLOnlyGormTypes` 守住 tag 转换。

- [ ] **Step 1: 写守卫测试（会失败）**

`pkgs/utils/dbutil/pgtags_test.go`：
```go
package dbutil

import (
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"
)

func repoRoot(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("cannot locate source file")
	}
	return filepath.Clean(filepath.Join(filepath.Dir(file), "..", "..", ".."))
}

func gormTag(line string) (string, bool) {
	const marker = `gorm:"`
	i := strings.Index(line, marker)
	if i < 0 {
		return "", false
	}
	rest := line[i+len(marker):]
	j := strings.IndexByte(rest, '"')
	if j < 0 {
		return "", false
	}
	return rest[:j], true
}

func TestNoMySQLOnlyGormTypes(t *testing.T) {
	bad := []*regexp.Regexp{
		regexp.MustCompile(`type:bigint unsigned(;|$)`),
		regexp.MustCompile(`type:int unsigned(;|$)`),
		regexp.MustCompile(`type:tinyint`),
		regexp.MustCompile(`type:int\(`),
		regexp.MustCompile(`type:(longtext|mediumtext|tinytext|blob)(;|$)`),
		regexp.MustCompile(`type:datetime`),
		regexp.MustCompile(`type:json(;|$)`),
	}
	dirs := []string{
		filepath.Join(repoRoot(t), "apps"),
		filepath.Join(repoRoot(t), "pkgs"),
		filepath.Join(repoRoot(t), "vendor", "github.com", "ygpkg", "yg-go", "storage"),
	}
	for _, dir := range dirs {
		err := filepath.WalkDir(dir, func(path string, d os.DirEntry, err error) error {
			if err != nil || d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
				return err
			}
			data, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			for n, line := range strings.Split(string(data), "\n") {
				tag, ok := gormTag(line)
				if !ok {
					continue
				}
				for _, re := range bad {
					if re.MatchString(tag) {
						t.Errorf("%s:%d: mysql-only gorm type matches %q", path, n+1, re.String())
					}
				}
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
}
```

- [ ] **Step 2: 运行确认失败并记录数量**

Run: `go test ./pkgs/utils/dbutil/ -run TestNoMySQLOnlyGormTypes -v`
Expected: FAIL，列出所有待改 tag；把输出保留到 Task 7 结束。

- [ ] **Step 3: patch vendor**

`vendor/github.com/ygpkg/yg-go/storage/fileinfo.go` 两处：
```go
AbortAt     *time.Time `gorm:"column:abort_at;type:timestamptz;comment:用户取消上传时间"`
CompletedAt *time.Time `gorm:"column:completed_at;type:timestamptz;comment:文件上传完成时间"`
```

- [ ] **Step 4: 在 README 记录 vendor 补丁**

`AGENTS.md` 的“关键事实”段追加一行：
```
- vendor 已提交；`go mod vendor` 会覆盖 `yg-go/storage/fileinfo.go` 的 timestamptz 补丁，重跑后需重打。
```

- [ ] **Step 5: Commit**

```bash
git add vendor/github.com/ygpkg/yg-go/storage/fileinfo.go pkgs/utils/dbutil/pgtags_test.go AGENTS.md
git commit -m "fix: patch vendored FileInfo timestamps for postgres"
```

---

### Task 5: 模型 tag 转换 A（account + 共享 pkgs）

**Files:**
- Modify:
  - `apps/account/models/accounttype/account_department.go`
  - `apps/account/models/accounttype/account_rel_employee_department.go`
  - `apps/account/models/accounttype/api_authorization.go`
  - `apps/account/models/accounttype/api_key.go`
  - `apps/account/models/accounttype/company.go`
  - `apps/account/models/accounttype/external_binding.go`
  - `apps/account/models/accounttype/individual.go`
  - `apps/account/models/accounttype/user.go`
  - `apps/account/models/accounttype/wechat.go`
  - `pkgs/connectors/tokenmgr/token_biz.go`
  - `pkgs/jobs/cronjob.go`
  - `pkgs/platform/admintype/admin_announcement.go`
  - `pkgs/platform/admintype/license.go`
  - `pkgs/platform/login_setting/login_setting.go`
  - `pkgs/task/task_info.go`
- Test: `pkgs/utils/dbutil/pgtags_test.go`（只跑，不改）

**Interfaces:**
- Consumes: Global Constraints 的类型映射。
- Produces: 这批文件不再出现 MySQL-only tag；`default:` 字符串已加引号。

- [ ] **Step 1: 机械替换 tag**

对上述文件按映射表替换 `type:` 值；`float`/`varchar`/`decimal`/`date`/`bigint` 不动。字符串默认值加单引号（本批仅 `apps/account/models/accounttype/individual.go:30 default:pending` 与 `company.go` 的 `type:json`）。

- [ ] **Step 2: 验证本批**

Run:
```bash
grep -rnE "type:(bigint unsigned|int unsigned|tinyint|int\(|longtext|mediumtext|datetime|json)" apps/account pkgs/connectors pkgs/jobs pkgs/platform pkgs/task --include=*.go
go build ./apps/account/... ./pkgs/...
```
Expected: grep 无输出；build 通过。

- [ ] **Step 3: Commit**

```bash
git add apps/account pkgs/connectors pkgs/jobs pkgs/platform pkgs/task
git commit -m "refactor: convert account and shared models to postgres types"
```

---

### Task 6: 模型 tag 转换 B（kechat + keapp + kesale + keinit）

**Files:**
- Modify:
  - `apps/keapp/models/apptype/application.go`
  - `apps/keapp/models/web/crawl_rule.go`
  - `apps/keapp/models/web/crawl_task.go`
  - `apps/keapp/models/web/resource.go`
  - `apps/kechat/models/chatmigration/migration_chat_session.go`
  - `apps/kechat/models/chattype/chat_agent.go`
  - `apps/kechat/models/chattype/chat_chart_canvas.go`
  - `apps/kechat/models/chattype/chat_chart.go`
  - `apps/kechat/models/chattype/chat_model.go`
  - `apps/kechat/models/chattype/chat_question_db_dataset.go`
  - `apps/kechat/models/chattype/chat_recent_used_model.go`
  - `apps/kechat/models/chattype/chat_session.go`
  - `apps/kechat/models/chattype/model_instance.go`
  - `apps/keinit/models/mysql/execute_recourd.go`
  - `apps/kesale/models/saletype/sale_order.go`
  - `apps/kesale/models/saletype/sale_order_item.go`
  - `apps/kesale/models/saletype/sale_payment_record.go`

**Interfaces:**
- Consumes: 类型映射。
- Produces: 这批文件无 MySQL-only tag；`apps/keapp/models/web/crawl_task.go:28` 删除 `ON UPDATE CURRENT_TIMESTAMP(3)`。

- [ ] **Step 1: 机械替换 tag**

- `crawl_task.go:28` 改为 `type:timestamptz(3);not null;default:CURRENT_TIMESTAMP(3)`（去掉 ` ON UPDATE ...`）。
- 字符串默认值加引号：`sale_order.go:18 default pending`、`sale_payment_record.go:23 default pending`。
- `type:json` → `type:jsonb`。

- [ ] **Step 2: 验证本批**

Run:
```bash
grep -rnE "type:(bigint unsigned|int unsigned|tinyint|int\(|longtext|mediumtext|datetime|json)|ON UPDATE CURRENT" apps/kechat apps/keapp apps/kesale apps/keinit --include=*.go
go build ./apps/kechat/... ./apps/keapp/... ./apps/kesale/... ./apps/keinit/...
```
Expected: grep 无输出；build 通过。

- [ ] **Step 3: Commit**

```bash
git add apps/kechat apps/keapp apps/kesale apps/keinit
git commit -m "refactor: convert chat, app and sale models to postgres types"
```

---

### Task 7: 模型 tag 转换 C（kecore）+ 默认值收口

**Files:**
- Modify: `apps/kecore/models/foresttype/*.go` 中 Task 4 测试列出的全部文件（当前 25 个）
- Test: `pkgs/utils/dbutil/pgtags_test.go`

**Interfaces:**
- Consumes: 类型映射。
- Produces: 全仓 `TestNoMySQLOnlyGormTypes` 通过。

- [ ] **Step 1: 按测试输出逐文件替换**

`apps/kecore/models/foresttype/`：`bigint unsigned`→`bigint`、`tinyint*`→`smallint`、`int(n)`→`integer`、`longtext`→`text`、`datetime(3)`→`timestamptz(3)`。

字符串默认值加引号（本批）：
- `article.go:57 default article`、`:61 default manual`、`:64 default company`
- `graph.go:57,86 default draft`
- `forest.go:120,182,183,184,185,186,187 default pending`、`:139 default uncreated`、`:188 default accept`
- `tag_group.go:20 default enable`、`tag.go:14 default enable`
- `ke_message_template.go:39 default draft`
- `ke_package.go:62 professional`、`:63 manual`、`:64 month`、`:66 draft`
- `ke_uin_message.go:37 default unread`

- [ ] **Step 2: 跑全仓守卫测试**

Run: `go test ./pkgs/utils/dbutil/ -run TestNoMySQLOnlyGormTypes -v`
Expected: PASS。

- [ ] **Step 3: 编译**

Run: `go build ./apps/kecore/...`
Expected: PASS。

- [ ] **Step 4: Commit**

```bash
git add apps/kecore pkgs/utils/dbutil/pgtags_test.go
git commit -m "refactor: convert core models to postgres types"
```

---

### Task 8: 修正 MySQL 专有 raw SQL 与保留字

**Files:**
- Modify: `apps/kecore/models/forest/forest.go:946`
- Modify: `apps/kesearch/models/globalsearch/forest.go:77,87-89`
- Modify: `apps/kesearch/models/globalsearch/agent.go:119`
- Modify: `apps/account/models/user/customer.go:401,404`
- Modify: `apps/kecore/models/forest/file_crud.go:446`
- Modify: `apps/account/models/employee/setting.go:33`
- Modify: `apps/account/models/user/user.go:25-26`
- Modify: `apps/account/models/account/account_rel_employee_department.go:179`
- Modify: `apps/account/models/employee/employee.go:160,210,266`
- Modify: `apps/account/models/employee/employee_crud.go:216,239`
- Modify: `apps/keinit/migrator/department.go:97`
- Modify: `pkgs/platform/company/companyemployee.go:135-136,147,149,180-181`
- Modify: `pkgs/platform/user/user_crud.go:130`

**Interfaces:**
- Consumes: §7.2/§7.3 的规则。
- Produces: raw SQL 可在 PG 执行；`manager_ids` 过滤真正生效。

- [ ] **Step 1: 函数替换**

```go
// forest.go:946 / globalsearch/forest.go:87,89
"(f.manager_ids::jsonb @> to_jsonb(?::bigint)) OR"
```
注意 `kesearch/models/globalsearch/forest.go` 里是 `forest.manager_ids`，同样加 `::jsonb`。

```go
// globalsearch/forest.go:77
Where("forest.name ~* ? or forest.description ~* ?", tokenStr, tokenStr)
// globalsearch/agent.go:119
Where("a.show_name ~* ? or v.description ~* ?", tokenStr, tokenStr)
```

```go
// customer.go:401
"CASE WHEN u.password IS NOT NULL AND u.password != '' THEN 1 ELSE 0 END AS has_password"
```

```go
// file_crud.go:446
days, err := strconv.Atoi(filter.Value[0])
if err != nil {
	return fmt.Errorf("invalid recent_days %q: %w", filter.Value[0], err)
}
query = query.Where("f.created_at >= ?", time.Now().AddDate(0, 0, -days))
```
（`strconv`/`time` 若未 import 则补；保留原错误返回风格。）

- [ ] **Step 2: 保留字加引号**

- `apps/account/models/user/user.go:25`：`JOIN "user" uin ON uin.user_id = "user".id`
- `apps/account/models/user/user.go:26`：`"user".phone = ?`
- `apps/account/models/user/customer.go:404`：`LEFT JOIN "user" u ON ui.user_id = u.id`
- `apps/account/models/employee/setting.go:33`：`Where("\"group\" = ?", ...)`
- 其余 `Joins("... JOIN user ...")` 统一改成 `JOIN "user" <alias> ...`（`employee.go`、`employee_crud.go`、`account_rel_employee_department.go`、`migrator/department.go`）。
- `pkgs/platform/company/companyemployee.go`：`LEFT JOIN "user" ...`，并把 `user.name`/`user.phone`/`user.deleted_at` 改成 `"user".name` 等（或无别名时统一 `"user".`）。
- `pkgs/platform/user/user_crud.go:130`：`on emp.user_id="user".id`。

- [ ] **Step 3: 用户模糊搜索改 ILIKE**

仅改用户输入的名称/标题搜索：`forest.name`、`file.name`、`tag.name`、`article.title`、`project.name`、`graph.name`、`keywords.word`、`api_key.name`。内部 `parent_ids LIKE` 保持 `LIKE`。

- [ ] **Step 4: 验证**

Run:
```bash
grep -rnE "FIND_IN_SET|DATE_SUB\(|REGEXP |JOIN user |FROM user |\buser\.[a-z_]+" apps pkgs --include=*.go | grep -v _test.go
go build ./apps/... ./pkgs/...
```
Expected: grep 仅剩已加引号写法（无输出最好）；build 通过。

- [ ] **Step 5: Commit**

```bash
git add apps pkgs
git commit -m "fix: replace mysql-only sql and quote reserved identifiers"
```

---

### Task 9: dbinit 重命名与种子变量替换

**Files:**
- Move: `apps/keinit/models/mysql/` → `apps/keinit/models/dbinit/`（包名 `dbinit`）
- Modify: `apps/keinit/cmd/mysql.go` → `apps/keinit/cmd/db.go`
- Modify: `apps/keinit/cmd/main.go`
- Modify: `apps/keinit/cmd/setting.go`
- Modify: `apps/keinit/models/es/execute.go`
- Delete: `apps/keinit/models/dbinit/variable.go`
- Modify: `apps/keinit/models/dbinit/init.go`
- Modify: `apps/keinit/models/dbinit/execute.go`
- Modify: `apps/keinit/models/dbinit/sql_script.go`
- Create: `apps/keinit/models/dbinit/variable_test.go`

**Interfaces:**
- `func InitDBData(ctx context.Context, db *gorm.DB, scriptDir string, envs map[string]string) error`
- `func ExecuteScripts(ctx context.Context, db *gorm.DB, scriptDir string, envs map[string]string) error`
- `func ExecuteSQLFile(gCtx context.Context, db *gorm.DB, fpath string, envs map[string]string) error`
- `func buildVarReplacer(envs map[string]string) *strings.Replacer`
- `func quoteSQL(s string) string`
- CLI：`init-db`，别名 `init-mysql`；`--sql-dir` 默认 `./scripts/postgres`；无 `--coze-sql-dir`。

- [ ] **Step 1: 写失败的变量替换测试**

`apps/keinit/models/dbinit/variable_test.go`：
```go
package dbinit

import (
	"strings"
	"testing"
)

func TestBuildVarReplacer(t *testing.T) {
	envs := map[string]string{
		"LLM_MODEL":           "m",
		"LLM_MODEL_URL":       "http://x",
		"BASE_HOST":           "it's",
		"ADMIN_PASSWORD_HASH": "",
	}
	got := buildVarReplacer(envs).Replace(
		"A @yg_LLM_MODEL B @yg_LLM_MODEL_URL C @yg_BASE_HOST D @yg_ADMIN_PASSWORD_HASH E {{input1}}")
	want := "A 'm' B 'http://x' C 'it''s' D '" + defaultAdminPasswordHash + "' E {{input1}}"
	if got != want {
		t.Fatalf("want %q\ngot  %q", want, got)
	}
}

func TestQuoteSQL(t *testing.T) {
	if got := quoteSQL("a'b"); got != "'a''b'" {
		t.Fatalf("got %q", got)
	}
	if got := quoteSQL(""); got != "''" {
		t.Fatalf("got %q", got)
	}
}
```
（`defaultAdminPasswordHash` 用旧 `variable.sqltpl` 里的常量值 `$2a$10$844pm5yT0GcnDzsh9YYi4e2sqTLgZWuDtJAogYzwR2pHSA5rnVlm.`。）

- [ ] **Step 2: 运行确认失败**

Run: `go test ./apps/keinit/models/dbinit/ -run 'TestBuildVarReplacer|TestQuoteSQL' -v`
Expected: FAIL（函数/包不存在）。

- [ ] **Step 3: 重命名包与函数**

```bash
git mv apps/keinit/models/mysql apps/keinit/models/dbinit
git mv apps/keinit/cmd/mysql.go apps/keinit/cmd/db.go
```
- 所有包声明 `package mysql` → `package dbinit`。
- 更新 import 路径（`cmd/db.go`、`cmd/setting.go`、`models/es/execute.go`）。
- `InitMysqlData` → `InitDBData`；`initMysqlEnv` → `initDBEnv`；`initMysqlEnvCmd` → `initDBCmd`。
- CLI：
  ```go
  cmd := &cobra.Command{Use: "init-db", Aliases: []string{"init-mysql"}, ...}
  cmd.Flags().StringVarP(&sqlDir, "sql-dir", "s", "./scripts/postgres", "sql dir path.")
  ```
- `main.go` 根命令 `sqlDir` 默认值改 `./scripts/postgres`，删除 `cozeSqlDir`。

- [ ] **Step 4: 实现 token 替换**

删除 `variable.go`。`init.go` 删除 `.sqltpl` 遍历块。

`execute.go`：
```go
const defaultAdminPasswordHash = "$2a$10$844pm5yT0GcnDzsh9YYi4e2sqTLgZWuDtJAogYzwR2pHSA5rnVlm."

func quoteSQL(s string) string { return "'" + strings.ReplaceAll(s, "'", "''") + "'" }

func buildVarReplacer(envs map[string]string) *strings.Replacer {
	pairs := make([]string, 0, len(envs)*2)
	keys := make([]string, 0, len(envs))
	for k := range envs {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool { return len(keys[i]) > len(keys[j]) })
	for _, k := range keys {
		v := envs[k]
		if k == "ADMIN_PASSWORD_HASH" && v == "" {
			v = defaultAdminPasswordHash
		}
		pairs = append(pairs, "@yg_"+k, quoteSQL(v))
	}
	return strings.NewReplacer(pairs...)
}
```
`ExecuteSQLFile` 读文件后、`ExecuteSQLReader` 前：
```go
content = buildVarReplacer(envs).Replace(content)
```
`ExecuteSQLReader` 改为接收 `io.Reader`（用 `strings.NewReader(content)`）。
`ExecuteScripts` 把 `envs` 透传。
`InitDBData` 把 `envs` 透传给 `ExecuteScripts`。

- [ ] **Step 5: 运行测试**

Run: `go test ./apps/keinit/models/dbinit/ -run 'TestBuildVarReplacer|TestQuoteSQL|TestParseSQLFile' -v`
Expected: PASS。

- [ ] **Step 6: Commit**

```bash
git add apps/keinit
git commit -m "refactor: rename keinit db init package and load sql vars by token"
```

---

### Task 10: 种子 SQL 改写为 PostgreSQL

**Files:**
- Move: `scripts/mysql/` → `scripts/postgres/`
- Modify: `scripts/postgres/v1.0_1__insert_chat.sql`
- Modify: `scripts/postgres/v1.0_2__insert_account.sql`
- Modify: `scripts/postgres/v1.0_3__insert_setting.sql`
- Delete: `scripts/postgres/variable.sqltpl`
- Keep: `scripts/postgres/var_env`（只作文档，不执行）
- Test: `apps/keinit/models/dbinit/seed_test.go`（新建）

**Interfaces:**
- Consumes: Task 9 的 token 替换。
- Produces: 三个 `.sql` 可在 PG 16 执行；显式 ID 表序列已校准。

- [ ] **Step 1: 移动目录**

```bash
git mv scripts/mysql scripts/postgres
git rm scripts/postgres/variable.sqltpl
```

- [ ] **Step 2: 通用改写（三个文件都做）**

- 删除 `SET NAMES utf8mb4;`。
- 删除所有反引号；所有表名/列名加双引号。
- 保留 `@yg_XXX` 不写死（由 Task 9 替换）。
- 所有含反斜杠的字符串字面量前加 `E`（本仓只有 `\n`、`\r`、`\"`、`\\`，PG E-string 全部支持）。例：`'a\nb'` → `E'a\nb'`，`'[{"a":\"b\"}]'` → `E'[{"a":"b"}]'`（或直接去掉 `\"` 的反斜杠）。
- `SUBSTRING_INDEX(@yg_BASE_HOST, '://', -1)` → `split_part(@yg_BASE_HOST, '://', 2)`（两处）。
- 所有 `{{inputN}}` 保持原样。

- [ ] **Step 3: v1.0_1 三处 agent 块改 CTE**

把「INSERT chat_agent → SELECT INTO @agent_id → INSERT chat_agent_version → SELECT INTO @agent_version_id → UPDATE chat_agent」合成一条。模板：
```sql
WITH a AS (
  INSERT INTO "chat_agent" ("uin", "company_id", "avatar_url", "name", "show_name", "public_scope", "version", "path", "agent_type", "created_type", "publish_status", "manager_ids", "external_status")
  VALUES (0, 0, '/assets/prompt-CEUUcXkn.png', 'sys_agent_user_query_rewrite', '【知识库问答】用户问答语义补充', 'company', 0, '/lesson-plan', 'prompt', 'user', 'published', NULL, 'disabled')
  RETURNING "id"
), v AS (
  INSERT INTO "chat_agent_version" ("created_at", "updated_at", "deleted_at", "agent_id", "description", "chat_model_ids", "temperature", "agent_type", "prompt_template", "greeting_message", "params", "forest_option")
  SELECT '2025-09-29 10:02:20.642', '2025-09-29 10:02:20.642', NULL, a."id", '补充语义', '[1]', 0.5, 'prompt',
  E'原 prompt 内容', '', E'[{"input":"input1",...}]', E'{"prompt_template":"","doc_forest_ids":null}'
  FROM a
  RETURNING "id"
)
UPDATE "chat_agent" SET "version" = v."id" FROM a, v WHERE "chat_agent"."id" = a."id";
```
对 `sys_agent_user_query_rewrite__zh-Hant`、`__en-US` 同样处理。注意 prompt 字面量必须保持单行，避免 `parseSQLReader` 误判。

- [ ] **Step 4: 追加序列校准**

在每个含显式 ID 的语句块末尾执行（放在全部 INSERT 之后、文件最后）：
```sql
SELECT setval(pg_get_serial_sequence('"chat_agent"', 'id'), COALESCE((SELECT MAX(id) FROM "chat_agent"), 1), true);
SELECT setval(pg_get_serial_sequence('"chat_agent_version"', 'id'), COALESCE((SELECT MAX(id) FROM "chat_agent_version"), 1), true);
SELECT setval(pg_get_serial_sequence('"chat_model"', 'id'), COALESCE((SELECT MAX(id) FROM "chat_model"), 1), true);
SELECT setval(pg_get_serial_sequence('"account_api_key"', 'id'), COALESCE((SELECT MAX(id) FROM "account_api_key"), 1), true);
SELECT setval(pg_get_serial_sequence('"account_privilege"', 'id'), COALESCE((SELECT MAX(id) FROM "account_privilege"), 1), true);
SELECT setval(pg_get_serial_sequence('"account_api_key_privilege"', 'id'), COALESCE((SELECT MAX(id) FROM "account_api_key_privilege"), 1), true);
SELECT setval(pg_get_serial_sequence('"user"', 'id'), COALESCE((SELECT MAX(id) FROM "user"), 1), true);
SELECT setval(pg_get_serial_sequence('"user_identification"', 'id'), COALESCE((SELECT MAX(id) FROM "user_identification"), 1), true);
SELECT setval(pg_get_serial_sequence('"company"', 'id'), COALESCE((SELECT MAX(id) FROM "company"), 1), true);
SELECT setval(pg_get_serial_sequence('"account_employee"', 'id'), COALESCE((SELECT MAX(id) FROM "account_employee"), 1), true);
SELECT setval(pg_get_serial_sequence('"account_department"', 'id'), COALESCE((SELECT MAX(id) FROM "account_department"), 1), true);
SELECT setval(pg_get_serial_sequence('"account_rel_employee_department"', 'id'), COALESCE((SELECT MAX(id) FROM "account_rel_employee_department"), 1), true);
```
`admin_login_setting`、`core_settings` 无显式 ID，不加。

- [ ] **Step 5: v1.0_2 / v1.0_3 细节**

- `INSERT INTO user` → `INSERT INTO "user"`；`@yg_ADMIN_PASSWORD_HASH` 保留。
- `company.quota` 的值 `'{\"qa_quota\": ...}'`：用 `E'{\"qa_quota\": ...}'` 或去掉反斜杠写成 `'{"qa_quota": ...}'`（二选一，保持入库是合法 JSON）。
- `v1.0_3` 的 `"group"`、`"key"`、`"default"`、`"describe"` 全部加双引号；`\r\n` 字面量加 `E` 前缀。

- [ ] **Step 6: 写种子守卫测试**

`apps/keinit/models/dbinit/seed_test.go`：
```go
package dbinit

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func TestSeedSQLIsPostgres(t *testing.T) {
	root := filepath.Join("..", "..", "..", "scripts", "postgres")
	files := []string{"v1.0_1__insert_chat.sql", "v1.0_2__insert_account.sql", "v1.0_3__insert_setting.sql"}
	bad := []string{"`", "SET NAMES", "INTO @", "SUBSTRING_INDEX("}
	for _, name := range files {
		data, err := os.ReadFile(filepath.Join(root, name))
		if err != nil {
			t.Fatal(err)
		}
		s := string(data)
		for _, b := range bad {
			if strings.Contains(s, b) {
				t.Errorf("%s contains %q", name, b)
			}
		}
		if regexp.MustCompile(`(?m)(JOIN|INTO|FROM|UPDATE)\s+user\b`).MatchString(s) {
			t.Errorf("%s has unquoted user identifier", name)
		}
		for _, tok := range regexp.MustCompile(`@yg_[A-Z_]+`).FindAllString(s, -1) {
			switch tok {
			case "@yg_BASE_HOST", "@yg_LLM_MODEL_APIKEY", "@yg_AGENT_MODEL_APIKEY", "@yg_ADMIN_PASSWORD_HASH":
			default:
				t.Errorf("%s uses unknown token %s", name, tok)
			}
		}
	}
	all, err := os.ReadFile(filepath.Join(root, files[0]))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(all), "{{input1}}") {
		t.Error("prompt template {{input1}} was lost")
	}
}
```

- [ ] **Step 7: 运行测试**

Run: `go test ./apps/keinit/models/dbinit/ -run TestSeedSQLIsPostgres -v`
Expected: PASS。

- [ ] **Step 8: Commit**

```bash
git add -A scripts/postgres apps/keinit/models/dbinit
git commit -m "chore: convert seed sql to postgres"
```

---

### Task 11: 配置示例、compose 与本地脚本切到 PostgreSQL

**Files:**
- Modify: 11 个 `apps/*/conf/**/config.yaml.example`
- Modify: `docker-compose.yml`
- Modify: `Makefile:173-174`
- Modify: `scripts/dev-up.sh:63,66`
- Modify: `apps/keinit/script/Dockerfile:29`
- Modify: `apps/keinit/conf/docker/kinit.env:1-2`
- Modify: `docs/local-development.md`、`docs/local-config-checklist.md`、`README.md`

**Interfaces:**
- Consumes: 前面的代码改动。
- Produces: 本地 `docker compose up -d postgres` + `keinit` 可完整初始化；租户 MySQL 仍可用。

- [ ] **Step 1: 改配置示例 DSN**

把 `database_conns` 中所有 `mysql://...` 替换为：
- test 环境：`postgres://corekg:123456@localhost:5434/corekg?sslmode=disable&TimeZone=Asia/Shanghai`
- docker 环境：`postgres://corekg:123456@postgres:5432/corekg?sslmode=disable&TimeZone=Asia/Shanghai`

同时删除 `coze:` 连接键（`apps/kechat/conf/test/config.yaml.example`、`apps/keinit/conf/test/config.yaml.example`、`apps/keinit/conf/docker/config.yaml.example`）。保留 `llm` 键（同库）。

`apps/keinit/conf/test/core_setting.yaml.example` 与 `apps/keinit/conf/docker/core_setting.yaml.example` 的 `coze_url`：保留键，把注释从“指向 workflow 应用自身”改为“外部 Coze 服务地址”，value 从 `http://localhost:8899` 改为 `https://change-me`。

检查清单：
```bash
grep -rn "mysql://" apps/*/conf --include=*.example
```
Expected: 无输出。

- [ ] **Step 2: compose 改造**

- 新增 `postgres` 服务（镜像 `postgres:16-alpine`，`POSTGRES_DB/USER/PASSWORD=corekg/corekg/123456`，`5434:5432`，`postgres_data` 卷，`pg_isready` 健康检查）。
- 原 `mysql` 服务改名为 `mysql-tenant`：删除 `MYSQL_EXTRA_DATABASES`，端口保持 `3308:3306`，卷 `mysql_data`。
- 控制面服务 `depends_on: mysql` 全部改 `postgres`（corekg、keinit、doc2pdf、description 等）。
- `keinit` 不依赖 `mysql-tenant`；command 保持默认（完整 `mainRun`）。
- 删除 `coze_static` 卷（Task 2 已删服务，这里确认卷声明也删）。
- 注释同步：`mysql-tenant` 仅服务租户数据面。

- [ ] **Step 3: Makefile / dev-up / Dockerfile / env**

`Makefile`：
```make
dev-postgres:
	docker compose up -d postgres
```
删除 `dev-mysql`（或保留为 `dev-mysql-tenant` 并指向 `mysql-tenant`，二者取一；不新增其他目标）。

`scripts/dev-up.sh`：服务列表把 `mysql` 换成 `postgres mysql-tenant`，端口列表把 `3308` 换成 `5434 3308`。

`apps/keinit/script/Dockerfile:`：`COPY ./scripts/mysql /app/scripts/mysql` → `COPY ./scripts/postgres /app/scripts/postgres`。

`apps/keinit/conf/docker/kinit.env` 前两行注释改为：
```
# keinit 初始化所需环境变量（docker-compose 模式），用于 scripts/postgres/*.sql 的 @yg_ token 替换。
```

- [ ] **Step 4: 文档**

`docs/local-development.md`、`docs/local-config-checklist.md`、`README.md`、`AGENTS.md`：
- DSN、端口 `3308→5434`、`dev-mysql→dev-postgres`。
- 删除 coze-static-loader / opencoze 描述；说明 `mysql-tenant` 仅用于租户数据面。
- `docs/corekg-code-service-dependency-analysis.md`、`docs/corekg-service-dependency-decommission-analysis.md` 是历史快照，不追改。

- [ ] **Step 5: 验证**

Run:
```bash
grep -rn "mysql://" apps/*/conf --include=*.example
grep -rn "opencoze\|coze-static" docker-compose.yml apps/keinit Makefile scripts
docker compose config >/dev/null
```
Expected: 前两条无输出；`docker compose config` 通过。

- [ ] **Step 6: Commit**

```bash
git add apps/*/conf docker-compose.yml Makefile scripts apps/keinit/script/Dockerfile apps/keinit/conf/docker/kinit.env docs README.md AGENTS.md
git commit -m "chore: switch configs, compose and local infra to postgres"
```

---

### Task 12: 全链路验证

**Files:** 不改代码（只修验证暴露的问题）。

**Interfaces:**
- Consumes: 全部前置 Task。
- Produces: 可交付的 PG 单栈。

- [ ] **Step 1: 编译与单测**

```bash
go build ./...
go test ./pkgs/utils/dbutil/ -run 'TestNoMySQLOnlyGormTypes' -v
go test ./pkgs/utils/dbutil/postgresdrv/ -v
go test ./apps/keinit/models/dbinit/ -v
make local APP=corekg
```
Expected: 全 PASS。

- [ ] **Step 2: 起 PG 并初始化**

```bash
docker compose up -d postgres
docker compose run --rm keinit init-db
```
Expected: 退出码 0；日志无 `init db data failed`。
（`init-db` 只做建表 + 种子 + core_settings；ES/MinIO/聊天模型由默认 `mainRun` 负责，留给 Step 5 冒烟前用 `docker compose up keinit` 验证。）

- [ ] **Step 3: 库内校验**

```bash
docker compose exec postgres psql -U corekg -d corekg -c '\dt' | grep -E 'workflow|agent_' || true
docker compose exec postgres psql -U corekg -d corekg -c '\d chat_agent'
docker compose exec postgres psql -U corekg -d corekg -c 'SELECT last_value FROM chat_agent_id_seq;'
docker compose exec postgres psql -U corekg -d corekg -c 'SELECT count(*) FROM yg_init_exec_recourd WHERE exec_status = '\''fail'\'';'
```
Expected: 无 coze 表；`chat_agent` 显示 `bigint`/`timestamptz`/`smallint`；序列值 > `MAX(id)`；失败记录 0。

- [ ] **Step 4: 幂等复跑**

```bash
docker compose run --rm keinit init-db
```
Expected: 日志显示跳过已执行脚本，退出码 0。

- [ ] **Step 5: 冒烟**

启动 `corekg`，手工验证：登录、知识库列表、文件上传/解析、Chat 一次问答、全局搜索、管理后台设置读写。
租户 MySQL：Excel Forest 建库、DB Knowledge 连接与对话。

- [ ] **Step 6: 最终 grep**

```bash
grep -rnE "FIND_IN_SET|DATE_SUB\(|REGEXP |ON DUPLICATE KEY" apps pkgs --include=*.go | grep -v _test.go
grep -rn "type:datetime\|bigint unsigned\|int unsigned\|longtext\|mediumtext" apps pkgs vendor/github.com/ygpkg/yg-go/storage --include=*.go
```
Expected: 无输出。

- [ ] **Step 7: Commit（仅当 Step 1-6 修了问题）**

```bash
git add -A
git commit -m "fix: address postgres verification findings"
```
