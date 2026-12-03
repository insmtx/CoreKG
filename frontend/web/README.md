# web

CoreKG 前端 Web 服务。只消费 `packages/contracts/` 生成的客户端与后端 `/v1` API，不复制后端业务规则。

当前是最小 Vite + TypeScript 页面，构建产物在 `dist/`，由 `deployment/build/web.Dockerfile` 的 nginx 托管。

```bash
pnpm --filter @corekg/web dev
pnpm --filter @corekg/web build
```
