# ADR：数据库连接级资源授权模型（2026-12-25）

- 状态：已采纳并实施（2026-12-25，P0；迁移 `v3.5_0007__database_connection_authorization.sql`）。
- 关联：`docs/design/V3_0_命名空间与插件架构.md` §4.3.2。
- 取代：2026-12-25 只读收口中“移除连接级授权”的临时口径；不恢复旧审批体系。

## 决策

数据库访问采用三层边界：

| 层次 | 负责 |
| --- | --- |
| Namespace 权限 | 用户是否有权在该 Namespace 使用数据库能力 |
| Connection 授权 | 当前 Namespace 是否被显式允许使用指定数据库连接 |
| Database Credential | 数据库账号实际能访问的库、表、视图 |

规则：

1. 一个数据库连接可显式授权给多个 Namespace；未授权即不可用。
2. Namespace `read` 权限不自动获得所有数据库连接访问权。
3. 连接可独立启用、禁用、撤销；授权变更写审计。
4. 凭据支持轮换与撤销；明文不入库、不回显。
5. 查询结果、历史快照与收藏读取时重新检查当前授权，不沿用创建时权限。
6. 授权由有权限的管理员直接配置，不引入审批流。
7. 生产连接仍必须使用只读或最小权限数据库账号；应用层 SQL 校验不替代数据库权限边界。

## 实施状态（2026-12-25）

- 新增 `database_connection_authorizations`（`connection_id`、`namespace_id`、`status`，状态仅 `active|disabled|revoked`，唯一 `(connection_id, namespace_id)`，索引 `(namespace_id, status)`/`(connection_id, status)`）；迁移为所有未删除连接回填 owner Namespace 的 `active` 授权。
- 连接创建同事务授予 owner 授权；`replaceIdentity` 轮换时授权继承到新连接、旧连接授权失效；软删除撤销全部授权；授权授予/禁用/启用/撤销写审计，不落凭据。
- 运行时浏览/描述/只读查询/历史/快照/收藏/查询源与 Agent MCP 全部按 active 授权解析并重新检查；未授权或不存在返回 404 `database_connection_not_found`，已授权但连接禁用返回 409 `database_connection_disabled`。
- 新增连接授权管理路由（列表/授予/禁用或启用/撤销），仅连接 owner Namespace 管理员可配置；不恢复旧审批体系。
- 旧 `database_connection_grants`/`database_query_requests` 表继续保留结构但不再读写。生产连接使用只读或最小权限数据库账号仍是部署硬要求。
