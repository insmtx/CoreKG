# corekg CLI

CoreKG 命令行应用：调用 CoreKG API / SDK，只做参数解析与输出。

契约来自 `../../../packages/contracts/`。构建：`pnpm --filter @corekg/cli-corekg build`。

## 文档全链路命令

```bash
export COREKG_BASE_URL=http://127.0.0.1:8080
export COREKG_API_KEY=<api_key>
corekg forest create demo
corekg upload <forest_id> ./doc.txt
corekg file <file_id> --wait
corekg chunks <file_id>
corekg search "关键词" --forest <forest_id>
corekg locate <file_id> <chunk_id>
```

`upload`、`file`、`chunks`、`search`、`locate` 均调用公开 `/api/*` 接口并输出 JSON；`file --wait` 会轮询到 `parse_status=parsed` 且 `index_status=indexed`，失败或超时退出码为 1。
