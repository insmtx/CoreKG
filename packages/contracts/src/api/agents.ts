import { z } from "zod";

export const AGENT_STATUSES = ["active", "archived"] as const;

export type AgentStatus = (typeof AGENT_STATUSES)[number];

const nameSchema = z.string().min(1).max(128);
const configSchema = z.record(z.string(), z.unknown());

export const agentCreateSchema = z
  .object({
    name: nameSchema,
    description: z.string().optional(),
    config: configSchema.optional(),
  })
  .strict();

/** Archive is a dedicated endpoint, so patch never touches status. */
export const agentPatchSchema = z
  .object({
    name: nameSchema.optional(),
    description: z.string().nullish(),
    config: configSchema.optional(),
  })
  .strict()
  .refine((patch) => Object.keys(patch).length > 0, { message: "at least one field required" });

/** Public agent row: public id only, never org/user numeric ids. */
export const agentResponseSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    config: configSchema,
    status: z.enum(AGENT_STATUSES),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .strict();

export type AgentCreateRequest = z.infer<typeof agentCreateSchema>;
export type AgentPatchRequest = z.infer<typeof agentPatchSchema>;
export type AgentResponse = z.infer<typeof agentResponseSchema>;
