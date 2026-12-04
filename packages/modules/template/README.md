# 模块模板

复制本目录为 `packages/modules/<domain>/`，再把 `package.json` 的 `name` 改为 `@corekg/<domain>`。

```text
src/
├── domain/          # 实体、值对象、领域事件，不依赖外部
├── application/     # 用例、事务边界、Port
├── infrastructure/  # Port 的适配实现
├── interfaces/      # HTTP / MCP / 消费者入口
└── index.ts         # 唯一公开边界
```

规则见 `../../AGENTS.md`：外部只能从包名导入；跨模块深层导入会被 ESLint `boundaries/dependencies` 拦截。
