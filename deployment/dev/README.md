# 本地开发覆盖

放本机专用的覆盖配置、证书、日志与临时文件；**不入库**。

- 环境变量：`cp deployment/env/env.example deployment/env/.env`，改完用 `--env-file deployment/env/.env` 启动。
- 本目录可以放 `*.local.*`，但不要放真实密钥；需要共享的默认值写进 `deployment/env/env.example`。
- 本机端口冲突时只改 `.env`，不要改 `deployment/env/docker-compose.yml` 的默认值。
