import { z } from "zod";
import { eventEnvelopeSchema, internalIdSchema, type EventEnvelope } from "./envelope.js";

const count = z.number().int().nonnegative();

/** Runtime artifact instance carried by pipeline step events (snake_case, design §5.5). */
const stepArtifactSchema = z.object({
  key: z.string().min(1),
  type: z.string().min(1),
  schema_version: z.string().min(1),
  cardinality: z.enum(["one", "many"]),
  value: z.unknown(),
});

/**
 * Payload schemas from docs/design/V3_1.6_事件.md. Objects are loose so adding a
 * field is backward compatible; removing or changing one needs a new event_version.
 * M1 events carry real fields; later-milestone events keep their id fields now and
 * gain the rest when their producing module lands.
 */
export const eventRegistry = {
  "source.synced": z.looseObject({
    source_id: internalIdSchema,
    document_count: count,
    failed_count: count,
  }),
  "document.uploaded": z.looseObject({
    document_id: internalIdSchema,
    version_id: internalIdSchema,
    content_hash: z.string().min(1),
  }),
  "document.parsed": z.discriminatedUnion("kind", [
    z.looseObject({
      kind: z.literal("text"),
      document_id: internalIdSchema,
      version_id: internalIdSchema,
      ir_version: z.string().min(1),
      block_count: count,
    }),
    z.looseObject({
      kind: z.literal("excel"),
      document_id: internalIdSchema,
      version_id: internalIdSchema,
      sheets: z.array(z.object({ id: internalIdSchema, name: z.string() })),
    }),
  ]),
  "document.parsed_failed": z.looseObject({
    document_id: internalIdSchema,
    version_id: internalIdSchema,
    error: z.string().min(1),
  }),
  "document.version_created": z.looseObject({
    document_id: internalIdSchema,
    version_id: internalIdSchema,
    version_no: z.number().int().positive(),
  }),
  "document.deleted": z.looseObject({ document_id: internalIdSchema }),
  "document.purged": z.looseObject({
    document_id: internalIdSchema,
    reason: z.string().min(1),
  }),
  "document.published": z.looseObject({
    document_id: internalIdSchema,
    version_id: internalIdSchema,
    run_id: internalIdSchema.optional(),
  }),
  "passage.created": z.looseObject({
    document_version_id: internalIdSchema,
    passage_count: count,
  }),
  "passage.invalidated": z.looseObject({ document_version_id: internalIdSchema }),
  "index.switched": z.looseObject({
    document_id: internalIdSchema,
    from_version_id: internalIdSchema.nullable(),
    to_version_id: internalIdSchema,
    // Null for manually switched or Excel versions, which have no embedding profile.
    embedding_profile_id: internalIdSchema.nullable(),
  }),
  "acl.changed": z.looseObject({
    resource_type: z.string().min(1),
    resource_id: internalIdSchema,
    subject_type: z.string().min(1),
    subject_id: internalIdSchema,
    action: z.string().min(1),
  }),
  "entity.created": z.looseObject({ entity_id: internalIdSchema }),
  "entity.updated": z.looseObject({ entity_id: internalIdSchema }),
  "entity.merged": z.looseObject({
    source_entity_id: internalIdSchema,
    target_entity_id: internalIdSchema,
  }),
  "entity.deleted": z.looseObject({ entity_id: internalIdSchema }),
  "relation.created": z.looseObject({ relation_id: internalIdSchema }),
  "relation.updated": z.looseObject({ relation_id: internalIdSchema }),
  "relation.deleted": z.looseObject({ relation_id: internalIdSchema }),
  "fact.proposed": z.looseObject({ fact_id: internalIdSchema }),
  "fact.published": z.looseObject({ fact_id: internalIdSchema }),
  "fact.deprecated": z.looseObject({ fact_id: internalIdSchema }),
  "event.published": z.looseObject({ event_id: internalIdSchema }),
  "ontology.updated": z.looseObject({
    ontology_id: internalIdSchema,
    version: z.number().int().positive(),
  }),
  "review.decided": z.looseObject({
    review_id: internalIdSchema,
    decision: z.string().min(1),
  }),
  "evidence.created": z.looseObject({
    evidence_id: internalIdSchema,
    target_type: z.string().min(1),
    target_id: internalIdSchema,
  }),
  "evidence.invalidated": z.looseObject({
    evidence_ids: z.array(internalIdSchema).min(1),
  }),
  "pipeline.run.started": z.looseObject({
    run_id: internalIdSchema,
    document_version_id: internalIdSchema,
    profile_id: internalIdSchema,
    profile_version: z.number().int().nonnegative(),
  }),
  "pipeline.step.requested": z.looseObject({
    run_id: internalIdSchema,
    step_id: internalIdSchema,
    step_no: z.number().int().positive(),
    attempt_no: z.number().int().positive(),
    kind: z.string().min(1),
    plugin: z.string().min(1),
    plugin_version: z.string().min(1),
    inputs: z.unknown(),
  }),
  "pipeline.step.completed": z.looseObject({
    run_id: internalIdSchema,
    step_id: internalIdSchema,
    step_no: z.number().int().positive(),
    attempt_no: z.number().int().positive(),
    artifacts: z.array(stepArtifactSchema),
    outputs: z.unknown().optional(),
    plugin: z.string().min(1).optional(),
    plugin_version: z.string().min(1).optional(),
  }),
  "pipeline.step.failed": z.looseObject({
    run_id: internalIdSchema,
    step_id: internalIdSchema,
    step_no: z.number().int().positive(),
    attempt_no: z.number().int().positive(),
    error: z.string().min(1),
    retryable: z.boolean(),
    artifacts: z.array(stepArtifactSchema).optional(),
  }),
  "pipeline.run.completed": z.looseObject({
    run_id: internalIdSchema,
    document_version_id: internalIdSchema,
  }),
  "pipeline.run.failed": z.looseObject({
    run_id: internalIdSchema,
    error: z.string().min(1),
  }),
  "pipeline.run.blocked": z.looseObject({
    run_id: internalIdSchema,
    error: z.string().min(1),
  }),
  "document.unpublished": z.looseObject({
    document_id: internalIdSchema,
    version_id: internalIdSchema,
    reason: z.string().min(1),
  }),
  "namespace.plugin.enabled": z.looseObject({
    namespace_id: internalIdSchema,
    plugin_key: z.string().min(1),
    plugin_version: z.string().min(1),
  }),
  "namespace.plugin.disabled": z.looseObject({
    namespace_id: internalIdSchema,
    plugin_key: z.string().min(1),
    plugin_version: z.string().min(1),
  }),
  "namespace.plugin.configured": z.looseObject({
    namespace_id: internalIdSchema,
    plugin_key: z.string().min(1),
    plugin_version: z.string().min(1),
    config_hash: z.string().min(1),
  }),
  "db.query.executed": z.looseObject({
    connection_id: internalIdSchema,
    actor_id: internalIdSchema,
    row_count: count,
    elapsed_ms: count,
    sql_sha256: z.string().regex(/^[0-9a-f]{64}$/),
    truncated: z.boolean(),
    principal_kind: z.enum(["user", "api_key"]).optional(),
    action: z.enum(["schema", "query", "execute"]).optional(),
    success: z.boolean().optional(),
    error_code: z.string().nullable().optional(),
  }),
  "db.statement.executed": z.looseObject({
    connection_id: internalIdSchema,
    actor_id: internalIdSchema,
    principal_kind: z.enum(["user", "api_key"]),
    affected_rows: count,
    row_count: count,
    elapsed_ms: count,
    sql_sha256: z.string().regex(/^[0-9a-f]{64}$/),
    success: z.boolean(),
    error_code: z.string().nullable().optional(),
    truncated: z.boolean(),
  }),
  "db.request.queued": z.looseObject({
    request_id: internalIdSchema,
    connection_id: internalIdSchema.nullable(),
    api_key_id: internalIdSchema,
    request_kind: z.enum(["access", "execute"]),
  }),
  "db.request.resolved": z.looseObject({
    request_id: internalIdSchema,
    decision: z.enum(["deny", "once", "read"]),
    status: z.enum([
      "pending",
      "executing",
      "granted",
      "completed",
      "denied",
      "failed",
      "unknown",
      "unavailable",
    ]),
    connection_id: internalIdSchema.nullable(),
    api_key_id: internalIdSchema,
    actor_id: internalIdSchema,
  }),
  "database.grant.changed": z.looseObject({
    connection_id: internalIdSchema,
    api_key_id: internalIdSchema.nullable(),
    level: z.enum(["read", "ask", "write", "none"]),
  }),
  "catalog.asset.registered": z.looseObject({
    asset_public_id: z.string().min(1),
    asset_type: z.string().min(1),
    owner_module: z.string().min(1),
    owner_key: z.string().min(1),
    retention_class: z.string().min(1),
  }),
  "catalog.asset.archived": z.looseObject({
    asset_public_id: z.string().min(1),
  }),
  "catalog.retention.changed": z.looseObject({
    data_class: z.string().min(1),
    version: z.number().int().positive(),
    retain_days: z.number().int().positive(),
    delete_mode: z.enum(["soft_then_purge", "tombstone_only"]),
    namespace_id: internalIdSchema,
  }),
  "agent.created": z.looseObject({
    agent_id: internalIdSchema,
    name: z.string().min(1),
  }),
  "agent.updated": z.looseObject({
    agent_id: internalIdSchema,
    name: z.string().min(1),
  }),
  "agent.archived": z.looseObject({
    agent_id: internalIdSchema,
  }),
  "storage.file.created": z.looseObject({
    file_public_id: z.string().min(1),
    owner_kind: z.enum(["platform", "plugin"]),
    owner_key: z.string().min(1),
    purpose: z.string().min(1),
    media_kind: z.string().min(1),
    size_bytes: z.number().int().nonnegative(),
    sha256: z.string().length(64),
  }),
  "storage.file.deleted": z.looseObject({
    file_public_id: z.string().min(1),
  }),
  "storage.derivative.created": z.looseObject({
    derivative_public_id: z.string().min(1),
    file_public_id: z.string().min(1),
    derivative_kind: z.string().min(1),
  }),
  // Memory events never carry content: memory_id is the internal id (never the
  // public id), the rest is scope/type/hash/version metadata (design §10.2.3).
  "memory.item.written": z.looseObject({
    memory_id: internalIdSchema,
    scope_type: z.string().min(1),
    memory_type: z.string().min(1),
    content_hash: z.string().min(1),
    version_no: z.number().int().positive(),
    status: z.string().min(1),
  }),
  "memory.item.corrected": z.looseObject({
    memory_id: internalIdSchema,
    scope_type: z.string().min(1),
    memory_type: z.string().min(1),
    content_hash: z.string().min(1),
    version_no: z.number().int().positive(),
    status: z.string().min(1),
  }),
  "memory.item.forgotten": z.looseObject({
    memory_id: internalIdSchema,
    scope_type: z.string().min(1),
    memory_type: z.string().min(1),
  }),
  // Plugin runtime events carry metadata/ids only, never record content.
  "plugin_collection.registered": z.looseObject({
    collection_public_id: z.string().min(1),
    plugin_key: z.string().min(1),
    indexed_field_count: z.number().int().nonnegative(),
    quota_records: z.number().int().positive(),
    quota_bytes: z.number().int().positive(),
  }),
  "plugin_query_source.updated": z.looseObject({
    plugin_key: z.string().min(1),
    source_name: z.string().min(1),
    action: z.enum(["declared", "removed"]),
  }),
  // Federated query events carry run/result accounting only, never SQL,
  // params or result rows (design §6.4).
  "query.run.executed": z.looseObject({
    run_id: internalIdSchema,
    run_kind: z.enum(["single", "aggregate"]),
    target_count: count,
    succeeded_count: count,
    failed_count: count,
    row_count: count,
    bytes_returned: count,
    elapsed_ms: count,
    truncated: z.boolean(),
  }),
  "query.result.saved": z.looseObject({
    saved_result_id: internalIdSchema,
    run_id: internalIdSchema,
    row_count: count,
  }),
} satisfies Record<string, z.ZodType>;

export type EventType = keyof typeof eventRegistry;

export const EVENT_TYPES = Object.keys(eventRegistry) as EventType[];

export const eventSamples: Record<EventType, unknown> = {
  "source.synced": { source_id: "1", document_count: 3, failed_count: 0 },
  "document.uploaded": { document_id: "42", version_id: "99", content_hash: "abc" },
  "document.parsed": {
    kind: "text",
    document_id: "42",
    version_id: "99",
    ir_version: "1.0",
    block_count: 12,
  },
  "document.parsed_failed": { document_id: "42", version_id: "99", error: "ocr timeout" },
  "document.version_created": { document_id: "42", version_id: "99", version_no: 2 },
  "document.deleted": { document_id: "42" },
  "document.purged": { document_id: "42", reason: "gdpr request" },
  "document.published": { document_id: "42", version_id: "99", run_id: "1" },
  "passage.created": { document_version_id: "99", passage_count: 5 },
  "passage.invalidated": { document_version_id: "99" },
  "index.switched": {
    document_id: "42",
    from_version_id: null,
    to_version_id: "99",
    embedding_profile_id: "7",
  },
  "acl.changed": {
    resource_type: "document",
    resource_id: "42",
    subject_type: "user",
    subject_id: "5",
    action: "read",
  },
  "entity.created": { entity_id: "1" },
  "entity.updated": { entity_id: "1" },
  "entity.merged": { source_entity_id: "2", target_entity_id: "1" },
  "entity.deleted": { entity_id: "1" },
  "relation.created": { relation_id: "1" },
  "relation.updated": { relation_id: "1" },
  "relation.deleted": { relation_id: "1" },
  "fact.proposed": { fact_id: "1" },
  "fact.published": { fact_id: "1" },
  "fact.deprecated": { fact_id: "1" },
  "event.published": { event_id: "1" },
  "ontology.updated": { ontology_id: "1", version: 2 },
  "review.decided": { review_id: "1", decision: "approved" },
  "evidence.created": { evidence_id: "1", target_type: "passage", target_id: "9" },
  "evidence.invalidated": { evidence_ids: ["1"] },
  "pipeline.run.started": {
    run_id: "1",
    document_version_id: "2",
    profile_id: "3",
    profile_version: 1,
  },
  "pipeline.step.requested": {
    run_id: "1",
    step_id: "4",
    step_no: 1,
    attempt_no: 1,
    kind: "parser",
    plugin: "parser-router",
    plugin_version: "1.0.0",
    inputs: {
      document_version: {
        key: "document_version",
        type: "corekg.document.version",
        schema_version: "1.0",
        cardinality: "one",
        value: { document_version_id: "2", document_id: "42", content_kind: "text", actor_id: 0 },
      },
    },
  },
  "pipeline.step.completed": {
    run_id: "1",
    step_id: "4",
    step_no: 1,
    attempt_no: 1,
    artifacts: [
      {
        key: "ir",
        type: "corekg.document.ir",
        schema_version: "1.0",
        cardinality: "one",
        value: { ir_uri: "file:///ir.json", ir_version: "1.0", parser: "plaintext" },
      },
    ],
    plugin: "parser-router",
    plugin_version: "1.0.0",
  },
  "pipeline.step.failed": {
    run_id: "1",
    step_id: "4",
    step_no: 1,
    attempt_no: 1,
    error: "boom",
    retryable: false,
  },
  "pipeline.run.completed": { run_id: "1", document_version_id: "2" },
  "pipeline.run.failed": { run_id: "1", error: "boom" },
  "pipeline.run.blocked": { run_id: "1", error: "blocked" },
  "document.unpublished": { document_id: "1", version_id: "2", reason: "duplicate" },
  "namespace.plugin.enabled": {
    namespace_id: "2",
    plugin_key: "document.tags",
    plugin_version: "1.0.0",
  },
  "namespace.plugin.disabled": {
    namespace_id: "2",
    plugin_key: "document.tags",
    plugin_version: "1.0.0",
  },
  "namespace.plugin.configured": {
    namespace_id: "2",
    plugin_key: "document.tags",
    plugin_version: "1.0.0",
    config_hash: "abc123",
  },
  "db.query.executed": {
    connection_id: "1",
    actor_id: "2",
    row_count: 1,
    elapsed_ms: 4,
    sql_sha256: "a".repeat(64),
    truncated: false,
  },
  "db.statement.executed": {
    connection_id: "1",
    actor_id: "2",
    principal_kind: "api_key",
    affected_rows: 1,
    row_count: 0,
    elapsed_ms: 7,
    sql_sha256: "a".repeat(64),
    success: true,
    error_code: null,
    truncated: false,
  },
  "db.request.queued": {
    request_id: "1",
    connection_id: "2",
    api_key_id: "3",
    request_kind: "execute",
  },
  "db.request.resolved": {
    request_id: "1",
    decision: "once",
    status: "completed",
    connection_id: "2",
    api_key_id: "3",
    actor_id: "4",
  },
  "database.grant.changed": {
    connection_id: "1",
    api_key_id: "2",
    level: "read",
  },
  "catalog.asset.registered": {
    asset_public_id: "abc123",
    asset_type: "document",
    owner_module: "document",
    owner_key: "1",
    retention_class: "document",
  },
  "catalog.asset.archived": { asset_public_id: "abc123" },
  "catalog.retention.changed": {
    data_class: "query_record",
    version: 2,
    retain_days: 90,
    delete_mode: "soft_then_purge",
    namespace_id: "3",
  },
  "agent.created": { agent_id: "1", name: "Research" },
  "agent.updated": { agent_id: "1", name: "Research v2" },
  "agent.archived": { agent_id: "1" },
  "storage.file.created": {
    file_public_id: "abc123",
    owner_kind: "platform",
    owner_key: "document",
    purpose: "source",
    media_kind: "other",
    size_bytes: 10,
    sha256: "0".repeat(64),
  },
  "storage.file.deleted": { file_public_id: "abc123" },
  "storage.derivative.created": {
    derivative_public_id: "def456",
    file_public_id: "abc123",
    derivative_kind: "thumbnail",
  },
  "memory.item.written": {
    memory_id: "7",
    scope_type: "user",
    memory_type: "episodic",
    content_hash: "a".repeat(64),
    version_no: 1,
    status: "active",
  },
  "memory.item.corrected": {
    memory_id: "7",
    scope_type: "user",
    memory_type: "semantic",
    content_hash: "b".repeat(64),
    version_no: 2,
    status: "active",
  },
  "memory.item.forgotten": {
    memory_id: "7",
    scope_type: "namespace",
    memory_type: "summary",
  },
  "plugin_collection.registered": {
    collection_public_id: "col123abc456",
    plugin_key: "acme.search",
    indexed_field_count: 2,
    quota_records: 10000,
    quota_bytes: 104857600,
  },
  "plugin_query_source.updated": {
    plugin_key: "acme.search",
    source_name: "orders.search",
    action: "declared",
  },
  "query.run.executed": {
    run_id: "1",
    run_kind: "aggregate",
    target_count: 2,
    succeeded_count: 1,
    failed_count: 1,
    row_count: 10,
    bytes_returned: 1024,
    elapsed_ms: 150,
    truncated: false,
  },
  "query.result.saved": { saved_result_id: "1", run_id: "1", row_count: 10 },
};

/** Validates the envelope, then the payload against the type's schema. */
export function parseEvent(input: unknown): EventEnvelope {
  const envelope = eventEnvelopeSchema.parse(input);
  const schema = eventRegistry[envelope.event_type as EventType];
  if (schema === undefined) {
    throw new Error(`unknown event type: ${envelope.event_type}`);
  }
  return { ...envelope, payload: schema.parse(envelope.payload) };
}
