import { z } from "zod";

/** Internal ids cross process boundaries as decimal strings so bigint never loses precision. */
export const internalIdSchema = z.string().regex(/^\d+$/, "must be a decimal id");

/**
 * Fixed envelope fields from docs/design/V3_1.6_事件.md. Payloads stay unknown
 * here; registry.ts validates them against the event-specific schema.
 */
export const eventEnvelopeSchema = z
  .object({
    event_id: z.string().min(1),
    event_type: z.string().min(1),
    event_version: z.number().int().positive(),
    aggregate_type: z.string().min(1),
    aggregate_id: internalIdSchema,
    aggregate_version: z.number().int().nonnegative(),
    org_id: internalIdSchema,
    namespace_id: internalIdSchema.optional(),
    /** @deprecated use namespace_id */
    space_id: internalIdSchema.optional(),
    occurred_at: z.iso.datetime(),
    trace_id: z.string().min(1),
    payload: z.unknown(),
  })
  .refine((value) => value.namespace_id !== undefined || value.space_id !== undefined, {
    message: "namespace_id or space_id is required",
    path: ["namespace_id"],
  });

type EnvelopeFields = z.infer<typeof eventEnvelopeSchema>;

export type EventEnvelope<T = unknown> = Omit<EnvelopeFields, "payload"> & { payload: T };
