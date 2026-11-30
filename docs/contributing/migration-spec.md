# 数据库迁移脚本规范

> 面向 CoreKG 贡献者的 PostgreSQL 迁移脚本编写约定。控制面脚本路径：`scripts/postgres/`；租户数据面（Excel Forest / DB Knowledge）的 MySQL 脚本仍放在 `scripts/mysql_saas/`。

## 基本规则

- **已发布版本的脚本除了有导致完全无法执行的语法错误外，都不允许修改**，一律通过新版本脚本实现变更或回滚
- **脚本文件仅执行一遍**
- 文件名：全小写、数字、下划线

## 文件命名

```
${version}_${seq}__${action}.sql
```

| 段 | 说明 | 示例 |
|---|---|---|
| `${version}` | 主版本号，可重复值 | `v1.6` |
| `${seq}` | 序号，可重复值 | `1`, `2`, `3` |
| `${action}` | 动作 | `create_table`, `insert_data`, `alter_table` 等 |

文件位置：`scripts/postgres/${version}_${seq}__${action}.sql`

示例：

- `scripts/postgres/v1.6_1__create_table.sql`
- `scripts/postgres/v1.6_2__insert_data.sql`
- `scripts/postgres/v1.7_1__alter_table.sql`

## 索引命名

索引统一使用以下前缀：

| 前缀 | 含义 |
|---|---|
| `uk_` | 唯一索引（Unique Key） |
| `idx_` | 普通索引（Index） |

## 常见写法示例

### 多条有外键关联的数据插入

```sql
WITH a AS (
  INSERT INTO "t1" ("id", "name") VALUES (1, 'a') RETURNING "id"
)
INSERT INTO "t2" ("id", "name", "t1_id") SELECT 1, 'b', "id" FROM a;
```

### 用占位符 + 变量替换字段中的部分内容

种子 SQL 中的 `@yg_XXX` 由 keinit 在执行前按环境变量值替换（`scripts/postgres/var_env` 列出可用键名）：

```sql
INSERT INTO "t1" ("id", "name") VALUES (1, CONCAT('a-', @yg_VAR_NAME, '-b'));
```

## PostgreSQL 注意事项

- 标识符统一用双引号，不要使用 MySQL 反引号；保留字（`"user"`、`"group"`、`"key"`）必须加引号。
- 字符串中含反斜杠时使用 `E'...'` 语法。
- 显式写入 `id` 后需校准序列：`SELECT setval(pg_get_serial_sequence('"t1"', 'id'), COALESCE((SELECT MAX(id) FROM "t1"), 1), true);`
- 布尔列使用 `TRUE` / `FALSE`，不要写 `0` / `1`。
