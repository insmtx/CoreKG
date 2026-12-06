# Singer Framework 企业级 TypeScript 应用框架规范

| 项 | 内容 |
| --- | --- |
| 版本 | v0.1（草案） |
| 状态 | 公司级技术标准，强制 |
| 适用范围 | 所有 TypeScript 后端服务与业务模块（CoreKG、InsGraph、Lework 等） |
| 关联交付物 | Specification（本文）、Starter（可运行模板）、Generator（代码生成器） |

## 1. 定位

Singer Framework 不是语言迁移的副产品，也不以替代 NestJS 为目标。它借鉴 Spring 的模块管理、依赖注入、生命周期、配置、事务与分层思想，落在 Fastify + TypeScript + PostgreSQL 生态上，形成一套可被工具强制执行的工程体系。

规范解决六类长期问题：

1. 每段业务代码有唯一归属：领域、模块、层次明确。
2. 依赖方向固定，禁止为开发便利跨模块调用或直连他人数据表。
3. 数据库、缓存、消息、日志、配置、事务、异常只有一套实现。
4. 新增模块、接口、任务、事件消费者有固定模板。
5. AI 生成的代码同样受约束，不允许各 Agent 自造架构。
6. 多系统独立部署、共享同一套工程规范与基础能力，可长期演进。

三条不可协商的决定：

- 项目不得自选架构，所有 TypeScript 后端遵循本规范。
- 基础设施不得重复建设，统一由框架提供。
- AI 与个人不得自由创造目录与依赖关系，由模板、生成器、静态检查和 CI 固化。

框架只承载通用机制，业务规则留在业务模块内，禁止把所有代码塞进一个巨型框架。

## 2. 架构总览

工程分四层：

| 层 | 职责 | 典型内容 |
| --- | --- | --- |
| Application | 应用入口与组装 | HTTP、Worker、MCP、CLI |
| Module | 业务领域 | Organization、Document、Retrieval、Entity、Fact |
| Framework | 技术机制 | DI、配置、日志、事务、事件、异常、生命周期、权限 |
| Infrastructure | 具体实现 | PostgreSQL、ES、NATS、Redis、S3、模型服务 |

强制原则：**业务模块依赖框架定义的抽象，框架通过基础设施实现抽象；业务代码不得直接依赖具体基础设施。**

以 Document 为例，模块只持有 `DocumentRepository` 接口，`PostgresDocumentRepository` 实现该接口，模块内不得 import `pg` 或任何 PostgreSQL 客户端。

依赖方向：

```
interfaces ──▶ application ──▶ domain
                    │              ▲
                    ▼              │
             infrastructure ───────┘   （实现 domain / application 定义的 Port，由 Module 装配）
```

## 3. 仓库结构

采用 pnpm Workspace + Turborepo，顶层四目录：

```
singer-platform/
├── apps/                 # 可独立部署的应用（HTTP / Worker / MCP，按运行特征拆，不按领域拆）
├── packages/
│   ├── framework/        # kernel、common、config、container、lifecycle、logging、errors、validation、
│   │                     # database、transaction、cache、messaging、event-bus、observability、
│   │                     # security、http、testing、scheduler
│   ├── modules/          # 业务模块，按 bounded context 划分
│   ├── integrations/     # 基础设施适配（postgres、elasticsearch、nats、redis、s3、模型服务）
│   ├── contracts/        # api、events、mcp、schemas
│   └── shared/           # ids、time、primitives（仅限明确的跨模块价值）
├── services/             # 专业计算服务（parser-python、specialized-go）
├── tools/                # generators、migrations、scripts
├── configs/  deployments/  docs/
└── pnpm-workspace.yaml  turbo.json  package.json  tsconfig.base.json
```

三条约束：

- `apps` 只负责组装，不实现领域业务。
- `packages/modules` 是业务代码的唯一归属地。
- `packages/framework` 由公司统一维护，业务模块不得自行实现同类能力。

模块不等于部署单元：按运行特征拆分可部署单元，各应用组装各自需要的模块集合，共享领域包与基础设施包，不强迫共享同一应用入口。

本仓映射（CoreKG）：`apps/` → `backend/`，`services/` → `backend/workers/`，`tools/migrations` → `database/migrations/`；不建顶层 `configs/`，配置示例随服务放在 `backend/<service>/config.example.yaml`。完整映射见 `docs/V3_仓库目录划分.md`。

## 4. 业务模块标准结构

所有业务模块使用同一目录结构，禁止团队自行设计。以 `packages/modules/document` 为例：

```
document/
├── src/
│   ├── domain/
│   │   ├── entities/  value-objects/  enums/  events/
│   │   ├── repositories/            # 仅接口
│   │   ├── services/                # 领域服务
│   │   └── errors/
│   ├── application/
│   │   ├── commands/<use-case>/{*.command.ts, *.handler.ts, *.result.ts}
│   │   ├── queries/<use-case>/{*.query.ts, *.handler.ts}
│   │   ├── services/
│   │   └── ports/                   # 外部能力接口
│   ├── infrastructure/
│   │   ├── persistence/             # *.po.ts、*.mapper.ts、*-repository.ts
│   │   ├── storage/                 # 外部适配 *.adapter.ts
│   │   └── subscribers/
│   ├── interfaces/
│   │   ├── http/{*.controller.ts, *.routes.ts, *.dto.ts, *.schema.ts}
│   │   └── mcp/*.tools.ts
│   ├── document.module.ts           # 模块装配入口（必需）
│   └── index.ts                     # 公开边界（必需）
├── tests/{unit, integration, fixtures}
├── package.json
└── tsconfig.json
```

## 5. 分层职责

| 层 | 职责 | 允许 | 禁止 |
| --- | --- | --- | --- |
| domain | 领域模型与规则 | 实体、值对象、领域服务、领域事件 | SQL、HTTP、ES、NATS 调用 |
| application | 用例编排 | 流程编排、事务边界、Port 调用、调 Repository | 直接访问数据库、拼 SQL |
| infrastructure | 技术实现 | Repository 实现、外部 API、消息适配 | 承载业务决策 |
| interfaces | 外部入口 | HTTP / MCP / 消息入口、DTO 转换 | 实现领域规则 |
| module | 装配 | 注册依赖、路由、事件订阅 | 实现业务功能 |

依赖规则：

- 允许：`interfaces → application → domain`；`infrastructure → domain / application ports`；任意层 → `shared` 中的基础类型。
- 禁止：`domain → infrastructure / interfaces`；`application → interfaces`；`module A` 引用 `module B` 的内部文件。

读模型不必绕行领域层：列表类查询由 Handler 直接调用 Repository 返回结果，禁止为形式统一而构造无规则意义的聚合对象。领域层只承载真实规则，不做中转站。

数据形态必须逐段转换，四者不互为唯一来源：

```
PostgreSQL Row → Mapper → Domain Entity → Application Result → API DTO
```

## 6. 模块装配与依赖注入

不使用装饰器、反射与隐式扫描作为框架核心。采用**显式模块注册 + 显式依赖注入**，使人和 AI 都能直接读出依赖关系。

### 6.1 模块定义

```ts
// document.module.ts
export const DocumentModule: ApplicationModule = {
  name: 'document',
  imports: [],
  providers: [
    { provide: DOCUMENT_REPOSITORY, useClass: PostgresDocumentRepository },
    CreateDocumentHandler,
    GetDocumentHandler,
  ],
  controllers: [DocumentController],
  exports: [],
  onModuleInit: async () => {},
  onModuleDestroy: async () => {},
};
```

### 6.2 依赖注入

接口定义在 `domain/repositories`，Token 由 `domain` 或模块根统一创建：

```ts
export const DOCUMENT_REPOSITORY = createToken<DocumentRepository>('DOCUMENT_REPOSITORY');

export class CreateDocumentHandler {
  constructor(private readonly repository: DocumentRepository) {}

  async execute(command: CreateDocumentCommand) {
    const document = Document.create(command);
    await this.repository.save(document);
    return { id: document.id };
  }
}
```

依赖经构造函数传入，绑定关系只在模块入口声明。

硬性禁止：

- 业务类内 `new` Repository、数据库连接或其它基础设施对象。
- 使用全局 Service Locator 取任意对象。
- 跨模块导入内部文件。
- 模块间循环依赖。

### 6.3 框架必须提供的能力

| 模块 | 职责 | 对标 |
| --- | --- | --- |
| Kernel | 应用核心、模块注册 | ApplicationContext |
| Container | 依赖注入 | IoC Container |
| Lifecycle | 启动与关闭 | Lifecycle |
| Config | 环境配置与校验 | Configuration |
| Database | 连接池 | DataSource |
| Transaction | 事务管理 | TransactionManager |
| Messaging | 消息生产与消费 | Message Broker |
| Event Bus | 领域事件与集成事件 | ApplicationEvent |
| Logging | 结构化日志 | Logging |
| Errors | 统一异常体系 | Exception Handling |
| Validation | 输入校验 | Validation |
| Security | 身份与权限上下文 | Security |
| Scheduler | 定时任务 | Scheduling |
| Observability | Trace / Metrics | Actuator |
| Testing | 测试容器、Mock、Fixture | Test Framework |

以上为公司级公共能力，业务团队不得在各项目重复实现。

## 7. 应用入口

应用只做组装：

```
apps/corekg-api/src/
├── main.ts            # 仅启动
├── modules.ts         # 仅组装
├── config/app.config.ts
└── bootstrap/{database,messaging,observability}.bootstrap.ts
```

```ts
// main.ts
const app = await createApplication({ name: 'corekg-api', modules: CoreKGModules });
await app.listen();

// modules.ts
export const CoreKGModules = [OrganizationModule, WorkspaceModule, KnowledgeSpaceModule, DocumentModule, RetrievalModule];
export const InsGraphModules = [OrganizationModule, WorkspaceModule, KnowledgeSpaceModule, EntityModule, RelationModule, FactModule, EvidenceModule];
```

应用之间共享领域能力，不共享应用入口。

## 8. 技术选型

第一版默认技术栈；专用库只作为 Port 后的适配器接入，不改变业务代码：

| 领域 | 选型 | 约束 |
| --- | --- | --- |
| 语言 / 运行时 | TypeScript / Node.js LTS | Strict Mode，统一版本 |
| 包管理 / Monorepo | pnpm / Turborepo | 禁止 npm、yarn |
| HTTP | Fastify | 唯一 HTTP 实现 |
| DI | 自研轻量 Container | 显式注入 |
| Schema 校验 | Zod | 边界校验 |
| SQL / DB | Kysely / pg | 类型安全 SQL，统一连接池 |
| Migration | SQL First | SQL 为唯一 Schema 权威 |
| 图查询 | PG（递归 CTE；AGE 可选）适配器 | 同一 Port；专用图库后置 |
| 检索 / 缓存 | PG（`tsvector` / `pgvector` / `pg_trgm` / `cache_entries`）适配器 | 统一封装；ES / Redis 后置 |
| 消息 | PG outbox / jobs 适配器 | 唯一 `MessageBus`；NATS 后置 |
| 对象存储 | S3 API（MinIO / SeaweedFS） | 统一封装 |
| 契约 | OpenAPI（自动生成 SDK）/ JSON Schema（事件版本化） | 契约先行 |
| 测试 | Vitest / Playwright | 单测与端到端固定框架 |
| 日志 / 可观测 | Pino / OpenTelemetry | 结构化日志与 Trace |
| 质量 | ESLint / Prettier / Husky + lint-staged | 统一规则，提交前检查 |

两条补充约束：

- Prisma 不得作为全系统唯一数据库抽象。系统存在大量复杂检索 SQL、PostgreSQL 特有能力和显式事务，Kysely 更能保持 SQL 可控性与类型提示。
- SQL Migration 是 Schema 权威；Kysely 类型由 Schema 生成；Kysely 类型、表定义、业务实体三者不得互相当作唯一来源。

## 9. 文件归属

| 后缀 | 唯一归属 | 内容 |
| --- | --- | --- |
| `*.entity.ts` | domain/entities | 领域实体 |
| `*.vo.ts` | domain/value-objects | 值对象 |
| `*.enum.ts` | domain/enums | 领域枚举 |
| `*.event.ts` | domain/events | 领域事件 |
| `*.repository.ts` | domain/repositories | Repository 接口 |
| `*.service.ts` | domain/services 或 application/services | 按职责区分，禁止混放 |
| `*.command.ts` | application/commands | 命令 |
| `*.query.ts` | application/queries | 查询 |
| `*.handler.ts` | application | 用例执行 |
| `*.port.ts` | application/ports | 外部能力接口 |
| `*.po.ts` / `*.mapper.ts` | infrastructure/persistence | 持久化对象与映射 |
| `*.adapter.ts` | infrastructure | 外部接口实现 |
| `*.controller.ts` / `*.routes.ts` | interfaces/http | HTTP 入口与路由 |
| `*.dto.ts` | interfaces | 输入输出 DTO |
| `*.schema.ts` | interfaces 或 contracts | Schema 校验 |
| `*.module.ts` | 模块根目录 | 依赖组装 |

六条硬规则：

1. 一个文件只承担一个主要职责。
2. 一个领域对象只有一个权威定义。
3. 一个领域模块只有一个权威写入入口。
4. 不允许跨模块引用内部目录。
5. 不允许在 `shared` 随意堆放业务代码。
6. 不允许用 `utils.ts`、`helpers.ts`、`common.ts` 逃避归属。

模块的 `index.ts` 即公开边界。外部只能 `import { DocumentModule } from '@singerai/document'` 或从包名导入公开类型；禁止 `@singerai/document/src/infrastructure/...` 这类深层导入。

## 10. 模块通信

| 场景 | 方式 | 示例 |
| --- | --- | --- |
| 同应用同步调用 | Application Port | Document 调 Permission |
| 同应用异步通知 | Domain Event | DocumentCreated |
| 跨应用 / 跨服务 | Integration Event（`MessageBus`）或 API | DocumentIndexed |

写路径统一使用 Outbox Pattern，避免事务提交成功而消息发送失败：

```
Application Handler → PostgreSQL（业务数据 + outbox 表，同一事务）→ 投递器（`MessageBus`）→ Parser / Indexing / Runtime
```

两类事件不得混用：

- Domain Event 描述领域内部发生的事实，进程内消费。
- Integration Event 描述需通知其他模块或系统的事实，跨进程传输。

集成事件必须具备：Schema、版本号、幂等键、追踪 ID、消费者重试策略。

## 11. 数据、事务与权限

### 11.1 Schema

`database/migrations` 存放 SQL 迁移（唯一权威），`database/generated` 存放由 Schema 生成的类型。Repository 负责访问，Mapper 负责 PO 与 Domain Model 转换。Domain Entity、数据库 Row、API DTO 三者互不充当对方定义。

### 11.2 事务

```ts
await transactionManager.run(async (tx) => {
  await documentRepository.save(document, tx);
  await evidenceRepository.save(evidence, tx);
});
```

- 事务边界由一次业务用例决定，不由单条 SQL 决定。
- Repository 不得自行开启事务。
- 跨 PostgreSQL 与 ES 的同步不使用分布式事务假象，改用 Outbox、异步投影与补偿。

### 11.3 权限上下文

每个请求携带统一上下文：

```ts
interface RequestContext {
  requestId: string;
  traceId: string;
  userId: string;
  organizationId: string;
  workspaceId?: string;
  knowledgeSpaceId?: string;
  permissions: string[];
  startedAt: Date;
}
```

`permissions` 数组不构成授权依据。资源访问必须由统一授权机制校验，且租户与资源权限过滤必须下推到数据库查询、ES 查询与图查询，不得只在 Controller 检查一次。

## 12. 架构防护

架构约束不能只写在 Markdown，必须由工具自动检查。

### 12.1 编译约束

`tsconfig.base.json` 至少开启：`strict`、`noImplicitAny`、`strictNullChecks`、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`、`noImplicitOverride`、`forceConsistentCasingInFileNames`、`noFallthroughCasesInSwitch`。禁止以 `any` 或忽略类型错误作为常规开发手段。

### 12.2 依赖边界检查

ESLint Boundaries 或 dependency-cruiser，按第 5 节规则声明允许矩阵，违规即失败。

### 12.3 CI 阻断

提交与合并前必须全部通过：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`。任一失败禁止合并。

独立集成测试（`tests/integration/`）不接入 CI，按需用 `pnpm test:integration` 或 `make integration-test` 手动执行；它自带环境、使用真实模型，规范见 `docs/contributing/integration-tests.md`。

### 12.4 代码生成器

禁止手工复制模块骨架。至少提供：

```
pnpm generate:module  <name>
pnpm generate:command <module> <name>
pnpm generate:query   <module> <name>
pnpm generate:event   <module> <name>
pnpm generate:worker  <name>
```

生成结果须包含文件命名、类名、接口、类型、测试文件、模块注册与导出定义。

### 12.5 AI 编码规范

仓库根放置 `AGENTS.md`，并以 `docs/` 承载细则：

```
docs/architecture/{overview,dependency-rules,module-structure,database-rules,event-rules,security-rules}.md
docs/development/{naming,testing,error-handling,coding-style}.md
docs/decisions/ADR-00x-*.md
```

`AGENTS.md` 必须声明：开发前先读哪些规范；新功能归属哪个模块；新增文件遵守什么结构；允许与禁止的依赖；必须走统一基础设施的操作；完成后必须运行的检查。

原则：**AI 可以负责实现代码，不能决定架构。**

## 13. 规范分级

| 级别 | 名称 | 强度 | 范围 |
| --- | --- | --- | --- |
| L0 | Engineering Standard | 强制 | 所有 TypeScript 项目：Strict、pnpm、ESLint、Prettier、Vitest、命名、Git、CI |
| L1 | Application Framework | 强制 | 所有业务服务：Kernel、Container、Lifecycle、Config、Logging、Database、Transaction、Messaging、Event Bus、Security、Observability |
| L2 | Domain Module Standard | 强制 | 所有业务模块：Domain、Application、Infrastructure、Interfaces、Module、Tests |

## 14. 实施顺序

| 阶段 | 内容 | 目标 |
| --- | --- | --- |
| 一 | Monorepo、TS Strict、ESLint/Prettier/Vitest、模块目录模板、生成器、依赖边界检查 | 任何人按同一规范创建模块 |
| 二 | Kernel、Container、Lifecycle、Config、Logging、Errors、Validation、HTTP | 具备统一启动与模块装配能力 |
| 三 | PostgreSQL/Kysely、Transaction、PG 适配的 cache/messaging、对象存储、OpenTelemetry；ES/NATS/Redis 作为可选适配器 | 所有应用共享基础设施实现 |
| 四 | Organization、Workspace、Permission、Document、Indexing、Retrieval、Entity、Fact、Evidence、Agent Harness、MCP | 用框架承载 CoreKG、InsGraph 与 Runtime |

不推荐先造完整框架。优先交付 **Singer Framework Starter**：一个包含 Fastify、DI、PostgreSQL、事务、NATS、日志、配置、测试的可运行示例，用真实代码和自动化检查验证约束，再抽象为正式框架。

三个交付物：

| 交付物 | 内容 | 目的 |
| --- | --- | --- |
| Specification | 架构、选型、目录、编码规则（本文） | 公司技术标准 |
| Starter | 可运行 TypeScript 项目模板 | 新项目直接初始化 |
| Generator | 模块、接口、Command、Query、Worker 生成器 | 限制归属与结构 |

## 15. 验收

- [ ] 任一业务模块可按第 4 节结构在 5 分钟内由生成器创建
- [ ] 依赖越界能被 CI 拦截，而非依赖评审发现
- [ ] 业务模块内无基础设施客户端直接引用
- [ ] 事务边界只出现在 application 层
- [ ] 集成事件均带 Schema、版本、幂等键与追踪 ID
- [ ] 所有跨租户查询在查询层带权限过滤
- [ ] `AGENTS.md` 与 `docs/architecture` 覆盖全部硬规则
- [ ] Starter 可在新仓库一键跑通构建、测试与本地依赖
