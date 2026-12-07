# web

CoreKG V3 前端：V2 的 React 18 + antd 页面整体搬入，页面与组件保持原样，只把请求层换到 V3 REST。

- `src/pages/**`、`src/components/**`：V2 页面与组件，按页面逐步验收；不在这里复制后端业务规则。
- `src/api/v3/**`：适配层。V2 的 `send(cmd, data)` 命令在这里映射到 V3 REST，并把 V3 的 `public_id` 转成页面使用的数字代理 id。
- `src/config/features.ts`：未开放区域的开关；部署时可在 `config.js` 写入 `window.__FEATURES = { graph: true }` 覆盖默认值。
- `src/router/index.tsx`：V2 路由表；关闭的区域仍注册路由，由 `FeatureGate` 渲染“该功能将在后续版本开放”。

交互、视觉与文案规范见 `docs/contributing/frontend-interaction-spec.md`，新页面与改动一律按它执行。

## 命令

```bash
pnpm --filter @corekg/web dev        # Vite 开发，/v3 代理到 127.0.0.1:18080
pnpm --filter @corekg/web build      # 产物在 dist/
pnpm --filter @corekg/web typecheck
pnpm --filter @corekg/web test
pnpm --filter @corekg/web lint
```

环境变量见 `.env.example`；开发默认走 `vite.config.ts` 的 `/v3` 代理，不需要 `VITE_API_URL`。

## 部署

`deployment/build/web.Dockerfile` 构建后由 nginx 托管。`deployment/build/nginx.conf` 把 `/v3/` 反向代理到 `corekg:8080`，关闭响应缓冲并放宽读超时以保证 SSE；`/config.js` 不缓存，便于部署时替换开关。上游服务名/端口以 `docs/design/V3_5.4_部署.md` 为准。
