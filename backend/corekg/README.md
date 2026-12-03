# corekg

知识库后端服务（HTTP）。只做组装：`src/main.ts` 启动、`src/modules.ts` 注册模块、`src/config/` 配置、`src/bootstrap/` 初始化依赖。

业务实现见 `../../packages/modules/`。当前 `modules` 为空，等业务模块落地后登记。

```bash
pnpm --filter @corekg/corekg build
pnpm --filter @corekg/corekg start   # 默认 0.0.0.0:8080，可用 HOST/PORT 覆盖
```
