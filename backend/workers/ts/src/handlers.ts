import type { JobHandler } from "@corekg/framework";

/** Document parsing and indexing register their job types here from M2 on. */
export const handlers: Record<string, JobHandler> = {};
