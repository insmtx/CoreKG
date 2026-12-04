import type { ModuleDefinition } from "@corekg/framework";
import { TenancyModule } from "@corekg/tenancy";

// 业务模块在 packages/modules 落地后登记到这里，由 bootstrap 装配。
export const modules: readonly ModuleDefinition[] = [TenancyModule];
