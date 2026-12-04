# PostgreSQL 迁移脚本

Schema 的唯一权威在 `database/migrations/`；编写、命名、兼容与执行规则见 `docs/contributing/migration-spec.md`。

- 执行：服务启动自动执行缺失迁移（API / Worker）；没有独立 `migrate` 命令。
- 已应用脚本的 checksum 被修改会让启动失败；改结构请新增脚本。
- V3 使用独立 database `corekg_v3` 与 `v3_schema_migrations`，不读写 V2 的迁移记录表。
