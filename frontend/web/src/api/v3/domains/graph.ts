import type {
  CandidateDetailDto,
  CandidateEditRequest,
  CandidateEvidenceDto,
  CandidateListResponse,
  CandidateStatusDto,
  CandidateTargetTypeDto,
  ConflictCenterResponse,
  EntityAliasListResponse,
  EntityAliasResponse,
  EventDetailResponse,
  EventListResponse,
  EventResponse,
  EventRevisionListResponse,
  EventRevisionResponse,
  EventUpdateRequest,
  ExtractionRunListResponse,
  ExtractionRunResponse,
  ExtractionTriggerRequest,
  FactDetailResponse,
  FactListResponse,
  FactResponse,
  FactRevisionListResponse,
  FactRevisionResponse,
  FactUpdateRequest,
  GraphBulkPreviewResponse,
  GraphBulkRequest,
  GraphBulkResponse,
  GraphEvidenceDto,
  GraphImportBulkResponse,
  GraphImportItem,
  GraphImportPreviewResponse,
  GraphNodePatchRequest,
  GraphNodeSearchResponse,
  GraphPathsRequest,
  GraphPathsResponse,
  GraphRelationPatchRequest,
  GraphSearchKindDto,
  GraphSearchModeDto,
  GraphSubgraphRequest,
  GraphSubgraphResponse,
  KnowledgeDeprecateRequest,
  NodeTimelineResponse,
  ObjectHistoryResponse,
  PublishRecordActionDto,
  PublishRecordDetailDto,
  PublishRecordDto,
  PublishRecordListResponse,
  ResolveConflictRequest,
  ResolveConflictResponse,
  SourceCandidateListResponse,
} from '@corekg/contracts'
import { fetchBlob, multipart, queryOf, rest, uploadWithProgress } from '../client'

export interface GraphSummary {
  public_id: string
  name: string
  description: string
  status: 'draft' | 'active' | 'archived'
  namespace_id: string
  ontology: { public_id: string; version: number }
  created_at: string
  updated_at: string
  /** Review config (task 2.6); absent on legacy responses, defaults server-side. */
  prevent_self_review?: boolean
  require_reviewer_role?: 'manager' | 'owner'
}

export interface GraphProperty {
  name: string
  type: 'string' | 'number' | 'time' | 'bool'
  required: boolean
}

export interface GraphTag {
  tag_id: number
  tag_name: string
  description: string
  properties: GraphProperty[]
}

export interface GraphEdge {
  edge_id: number
  name: string
  source_tag_id: number | null
  target_tag_id: number | null
}

export interface GraphNode {
  public_id: string
  tag_id: number
  class: string
  name: string
  properties: Record<string, unknown>
  visibility: string
  status: string
  confidence: number | null
  version: number
}

export interface GraphRelation {
  public_id: string
  type_id: number
  type: string
  subject: string
  object: string
  properties: Record<string, unknown>
  valid_from: string
  valid_to: string | null
  visibility: string
  status: string
  version: number
}

export type GraphEvidence = GraphEvidenceDto

export interface GraphNodeDetail extends GraphNode {
  outgoing: GraphRelation[]
  incoming: GraphRelation[]
  evidence: GraphEvidence[]
  facts: FactRevisionResponse[]
  events: EventRevisionResponse[]
  aliases: EntityAliasResponse[]
}

export interface GraphSubgraph {
  nodes: GraphNode[]
  edges: GraphRelation[]
}

/** Extraction/review wire types come from contracts (task 2.6 ruling 2). */
export type ExtractionRun = ExtractionRunResponse
export type ReviewEvidence = CandidateEvidenceDto
export type ReviewCandidate = CandidateDetailDto
export type PublishRecord = PublishRecordDto

export interface CandidateFilters {
  status?: CandidateStatusDto
  target_type?: CandidateTargetTypeDto
  has_validation_errors?: boolean
  cursor?: string
  limit?: number
}

export interface ReviewFilters extends CandidateFilters {
  min_confidence?: number
  max_confidence?: number
}

export interface PublishRecordFilters {
  target_type?: CandidateTargetTypeDto
  target_public_id?: string
  action?: PublishRecordActionDto
  cursor?: string
  limit?: number
}

export interface Page<T> {
  items: T[]
  nextCursor?: string | null
}

const base = (graphId: string) => `/v3/graphs/${encodeURIComponent(graphId)}`

export function listGraphs(namespaceId?: string): Promise<Page<GraphSummary>> {
  const query =
    namespaceId === undefined ? '' : `?namespace_id=${encodeURIComponent(namespaceId)}`
  return rest<Page<GraphSummary>>('GET', `/v3/graphs${query}`)
}

export async function createGraph(input: {
  name: string
  description?: string
  namespaceId?: string
}): Promise<GraphSummary> {
  return rest<GraphSummary>('POST', '/v3/graphs', {
    name: input.name,
    ...(input.description === undefined ? {} : { description: input.description }),
    ...(input.namespaceId === undefined ? {} : { namespace_id: input.namespaceId }),
  })
}

export function getGraph(graphId: string): Promise<GraphSummary> {
  return rest<GraphSummary>('GET', base(graphId))
}

export function updateGraph(
  graphId: string,
  input: {
    name?: string
    description?: string
    prevent_self_review?: boolean
    require_reviewer_role?: 'manager' | 'owner'
  },
): Promise<GraphSummary> {
  return rest<GraphSummary>('PATCH', base(graphId), input)
}

export function archiveGraph(graphId: string): Promise<void> {
  return rest<void>('DELETE', base(graphId))
}

export interface RecognizedGraphTag {
  name: string
  description: string
  properties: GraphProperty[]
}

export function recognizeGraphEntityTypes(
  input: string,
  namespaceId: string,
): Promise<{ items: RecognizedGraphTag[] }> {
  return rest('POST', '/v3/recognitions', { scene: 'graph_entity_types', input, namespace_id: namespaceId })
}

export function listTags(graphId: string): Promise<{ version: number; items: GraphTag[] }> {
  return rest('GET', `${base(graphId)}/tags`)
}

export function createTag(
  graphId: string,
  input: { name: string; description?: string; properties?: GraphProperty[] },
): Promise<GraphTag> {
  return rest<GraphTag>('POST', `${base(graphId)}/tags`, input)
}

export function updateTag(
  graphId: string,
  tagId: number,
  input: { name?: string; description?: string; properties?: GraphProperty[] },
): Promise<GraphTag> {
  return rest<GraphTag>('PATCH', `${base(graphId)}/tags/${tagId}`, input)
}

export function deleteTag(graphId: string, tagId: number): Promise<void> {
  return rest<void>('DELETE', `${base(graphId)}/tags/${tagId}`)
}

export function listEdges(graphId: string): Promise<{ version: number; items: GraphEdge[] }> {
  return rest('GET', `${base(graphId)}/edges`)
}

export function createEdge(
  graphId: string,
  input: { name: string; source_tag_id?: number | null; target_tag_id?: number | null },
): Promise<GraphEdge> {
  return rest<GraphEdge>('POST', `${base(graphId)}/edges`, input)
}

export function updateEdge(
  graphId: string,
  edgeId: number,
  input: { source_tag_id?: number | null; target_tag_id?: number | null },
): Promise<GraphEdge> {
  return rest<GraphEdge>('PATCH', `${base(graphId)}/edges/${edgeId}`, input)
}

export function deleteEdge(graphId: string, edgeId: number): Promise<void> {
  return rest<void>('DELETE', `${base(graphId)}/edges/${edgeId}`)
}

export function importTemplate(
  graphId: string,
  template: {
    tags: Array<{ name: string; description?: string; properties?: GraphProperty[] }>
    edges: Array<{ name: string; source?: string; target?: string }>
  },
): Promise<{ version: number }> {
  return rest('POST', `${base(graphId)}/template`, template)
}

export function listNodes(
  graphId: string,
  query: {
    q?: string
    tagId?: number
    tagIds?: number[]
    asOf?: string
    cursor?: string
    limit?: number
  } = {},
): Promise<Page<GraphNode>> {
  return rest<Page<GraphNode>>(
    'GET',
    `${base(graphId)}/nodes${queryOf({
      q: query.q,
      tag_id: query.tagId,
      tag_ids: query.tagIds?.join(','),
      as_of: query.asOf,
      cursor: query.cursor,
      limit: query.limit,
    })}`,
  )
}

/** Full graph search across entities/relations/facts/events (task 3.3). */
export function searchGraphNodes(
  graphId: string,
  query: {
    query: string
    mode?: GraphSearchModeDto
    kinds?: GraphSearchKindDto[]
    as_of?: string
    cursor?: string
    limit?: number
  },
): Promise<GraphNodeSearchResponse> {
  return rest<GraphNodeSearchResponse>(
    'GET',
    `${base(graphId)}/nodes/search${queryOf({
      q: query.query,
      mode: query.mode,
      kinds: query.kinds?.join(','),
      as_of: query.as_of,
      cursor: query.cursor,
      limit: query.limit,
    })}`,
  )
}

export function getNode(
  graphId: string,
  nodeId: string,
  query: { asOf?: string; recordedAsOf?: string } = {},
): Promise<GraphNodeDetail> {
  return rest<GraphNodeDetail>(
    'GET',
    `${base(graphId)}/nodes/${encodeURIComponent(nodeId)}${queryOf({
      as_of: query.asOf,
      recorded_as_of: query.recordedAsOf,
    })}`,
  )
}

/** Timeline of one node; relations are current-only (design §6.5 limitation). */
export function getNodeTimeline(
  graphId: string,
  nodeId: string,
  query: { asOf?: string; recordedAsOf?: string } = {},
): Promise<NodeTimelineResponse> {
  return rest<NodeTimelineResponse>(
    'GET',
    `${base(graphId)}/nodes/${encodeURIComponent(nodeId)}/timeline${queryOf({
      as_of: query.asOf,
      recorded_as_of: query.recordedAsOf,
    })}`,
  )
}

export function listGraphConflicts(graphId: string): Promise<ConflictCenterResponse> {
  return rest<ConflictCenterResponse>('GET', `${base(graphId)}/conflicts`)
}

export function resolveGraphConflict(
  graphId: string,
  input: ResolveConflictRequest,
): Promise<ResolveConflictResponse> {
  return rest<ResolveConflictResponse>('POST', `${base(graphId)}/conflicts/resolve`, input)
}

/** Entity aliases (design §6.2); a merged public id resolves to the canonical. */
export function listNodeAliases(nodeId: string): Promise<EntityAliasListResponse> {
  return rest('GET', `/v3/entities/${encodeURIComponent(nodeId)}/aliases`)
}

export function addNodeAlias(nodeId: string, alias: string): Promise<EntityAliasResponse> {
  return rest('POST', `/v3/entities/${encodeURIComponent(nodeId)}/aliases`, { alias })
}

export function removeNodeAlias(nodeId: string, aliasId: string): Promise<void> {
  return rest<void>(
    'DELETE',
    `/v3/entities/${encodeURIComponent(nodeId)}/aliases/${encodeURIComponent(aliasId)}`,
  )
}

/** Facts of one namespace; `revisions` switches to the revision store (§6.4). */
export interface FactListFilters {
  subjectId?: string
  predicate?: string
  asOf?: string
  includeDeprecated?: boolean
  recordedAsOf?: string
  limit?: number
}

export function listFacts(namespaceId: string, filters: FactListFilters = {}): Promise<FactListResponse> {
  return rest(
    'GET',
    `/v3/facts${queryOf({
      namespace_id: namespaceId,
      subject_id: filters.subjectId,
      predicate: filters.predicate,
      as_of: filters.asOf,
      include_deprecated: filters.includeDeprecated,
      recorded_as_of: filters.recordedAsOf,
      limit: filters.limit ?? 200,
    })}`,
  )
}

export function listFactRevisions(
  namespaceId: string,
  filters: FactListFilters = {},
): Promise<FactRevisionListResponse> {
  return rest(
    'GET',
    `/v3/facts${queryOf({
      namespace_id: namespaceId,
      subject_id: filters.subjectId,
      predicate: filters.predicate,
      as_of: filters.asOf,
      include_deprecated: filters.includeDeprecated,
      revisions: true,
      recorded_as_of: filters.recordedAsOf,
      limit: filters.limit ?? 200,
    })}`,
  )
}

export function getFact(namespaceId: string, factId: string): Promise<FactDetailResponse> {
  return rest('GET', `/v3/facts/${encodeURIComponent(factId)}${queryOf({ namespace_id: namespaceId })}`)
}

export function listFactHistory(
  namespaceId: string,
  factId: string,
  query: { asOf?: string; recordedAsOf?: string } = {},
): Promise<{ items: FactRevisionResponse[] }> {
  return rest(
    'GET',
    `/v3/facts/${encodeURIComponent(factId)}/revisions${queryOf({
      namespace_id: namespaceId,
      as_of: query.asOf,
      recorded_as_of: query.recordedAsOf,
    })}`,
  )
}

export function updateFact(factId: string, input: FactUpdateRequest): Promise<FactResponse> {
  return rest('PATCH', `/v3/facts/${encodeURIComponent(factId)}`, input)
}

export function deprecateFact(factId: string, input: KnowledgeDeprecateRequest): Promise<FactResponse> {
  return rest('POST', `/v3/facts/${encodeURIComponent(factId)}/deprecate`, input)
}

export interface EventListFilters {
  subjectId?: string
  asOf?: string
  from?: string
  to?: string
  includeDeprecated?: boolean
  recordedAsOf?: string
  limit?: number
}

export function listEvents(namespaceId: string, filters: EventListFilters = {}): Promise<EventListResponse> {
  return rest(
    'GET',
    `/v3/events${queryOf({
      namespace_id: namespaceId,
      subject_id: filters.subjectId,
      as_of: filters.asOf,
      from: filters.from,
      to: filters.to,
      include_deprecated: filters.includeDeprecated,
      recorded_as_of: filters.recordedAsOf,
      limit: filters.limit ?? 200,
    })}`,
  )
}

export function listEventRevisions(
  namespaceId: string,
  filters: EventListFilters = {},
): Promise<EventRevisionListResponse> {
  return rest(
    'GET',
    `/v3/events${queryOf({
      namespace_id: namespaceId,
      subject_id: filters.subjectId,
      as_of: filters.asOf,
      include_deprecated: filters.includeDeprecated,
      revisions: true,
      recorded_as_of: filters.recordedAsOf,
      limit: filters.limit ?? 200,
    })}`,
  )
}

export function getEvent(namespaceId: string, eventId: string): Promise<EventDetailResponse> {
  return rest('GET', `/v3/events/${encodeURIComponent(eventId)}${queryOf({ namespace_id: namespaceId })}`)
}

export function listEventHistory(
  namespaceId: string,
  eventId: string,
  query: { asOf?: string; recordedAsOf?: string } = {},
): Promise<{ items: EventRevisionResponse[] }> {
  return rest(
    'GET',
    `/v3/events/${encodeURIComponent(eventId)}/revisions${queryOf({
      namespace_id: namespaceId,
      as_of: query.asOf,
      recorded_as_of: query.recordedAsOf,
    })}`,
  )
}

export function updateEvent(eventId: string, input: EventUpdateRequest): Promise<EventResponse> {
  return rest('PATCH', `/v3/events/${encodeURIComponent(eventId)}`, input)
}

export function deprecateEvent(eventId: string, input: KnowledgeDeprecateRequest): Promise<EventResponse> {
  return rest('POST', `/v3/events/${encodeURIComponent(eventId)}/deprecate`, input)
}

/** Facts/events of one entity, used by the split migration picker. */
export function listEntityFacts(namespaceId: string, subjectId: string): Promise<FactListResponse> {
  return listFacts(namespaceId, { subjectId })
}

export function listEntityEvents(namespaceId: string, subjectId: string): Promise<EventListResponse> {
  return listEvents(namespaceId, { subjectId })
}

export function neighbors(
  graphId: string,
  nodeId: string,
  query: { depth?: number; direction?: 'out' | 'in' | 'both'; limit?: number } = {},
): Promise<GraphSubgraph> {
  return rest<GraphSubgraph>(
    'GET',
    `${base(graphId)}/nodes/${encodeURIComponent(nodeId)}/neighbors${queryOf(query)}`,
  )
}

export function queryGraph(
  graphId: string,
  input: {
    start: string
    depth?: number
    direction?: 'out' | 'in' | 'both'
    edge_type_id?: number | null
    limit?: number
  },
): Promise<GraphSubgraph> {
  return rest<GraphSubgraph>('POST', `${base(graphId)}/query`, input)
}

/** Bounded simple-path search between two nodes (task 3.1, design §6.5). */
export function findPaths(graphId: string, input: GraphPathsRequest): Promise<GraphPathsResponse> {
  return rest<GraphPathsResponse>('POST', `${base(graphId)}/paths`, input)
}

/** Multi-start bounded neighborhood (task 3.1, design §6.5). */
export function fetchSubgraph(
  graphId: string,
  input: GraphSubgraphRequest,
): Promise<GraphSubgraphResponse> {
  return rest<GraphSubgraphResponse>('POST', `${base(graphId)}/subgraph`, input)
}

export function previewBulk(
  graphId: string,
  input: GraphBulkRequest,
): Promise<GraphBulkPreviewResponse> {
  return rest<GraphBulkPreviewResponse>('POST', `${base(graphId)}/bulk/preview`, input)
}

export function runBulk(graphId: string, input: GraphBulkRequest): Promise<GraphBulkResponse> {
  return rest<GraphBulkResponse>('POST', `${base(graphId)}/bulk`, input)
}

/** Authenticated JSON/CSV export download (task 3.1). */
export function exportGraph(graphId: string, format: 'json' | 'csv'): Promise<Blob> {
  return fetchBlob(`${base(graphId)}/export${queryOf({ format })}`)
}

export function listRelations(
  graphId: string,
  query: { subject?: string; object?: string; typeId?: number; q?: string; limit?: number } = {},
): Promise<Page<GraphRelation>> {
  return rest<Page<GraphRelation>>(
    'GET',
    `${base(graphId)}/relations${queryOf({
      subject: query.subject,
      object: query.object,
      type_id: query.typeId,
      q: query.q,
      limit: query.limit,
    })}`,
  )
}

export function createNode(
  graphId: string,
  input: { tag_id: number; name: string; properties?: Record<string, unknown> },
): Promise<GraphNode> {
  return rest<GraphNode>('POST', `${base(graphId)}/nodes`, input)
}

export function updateNode(
  graphId: string,
  nodeId: string,
  input: GraphNodePatchRequest,
): Promise<GraphNode> {
  return rest<GraphNode>('PATCH', `${base(graphId)}/nodes/${encodeURIComponent(nodeId)}`, input)
}

export function createRelation(
  graphId: string,
  input: {
    type_id: number
    subject: string
    object: string
    properties?: Record<string, unknown>
    valid_from?: string
    valid_to?: string | null
  },
): Promise<GraphRelation> {
  return rest<GraphRelation>('POST', `${base(graphId)}/relations`, input)
}

export function updateRelation(
  graphId: string,
  relationId: string,
  input: GraphRelationPatchRequest,
): Promise<GraphRelation> {
  return rest<GraphRelation>(
    'PATCH',
    `${base(graphId)}/relations/${encodeURIComponent(relationId)}`,
    input,
  )
}

export function triggerExtraction(
  graphId: string,
  input: ExtractionTriggerRequest = {},
): Promise<{ items: ExtractionRunResponse[] }> {
  return rest('POST', `${base(graphId)}/extractions`, input)
}

export function listExtractions(
  graphId: string,
  query: { cursor?: string; limit?: number } = {},
): Promise<ExtractionRunListResponse> {
  return rest(
    'GET',
    `${base(graphId)}/extractions${queryOf({ cursor: query.cursor, limit: query.limit })}`,
  )
}

export function getExtraction(runId: string): Promise<ExtractionRunResponse> {
  return rest('GET', `/v3/extractions/${encodeURIComponent(runId)}`)
}

/** Run-level retry; re-runs failed/skipped blocks of a failed or budget-exceeded run. */
export function retryExtraction(runId: string): Promise<ExtractionRunResponse> {
  return rest('POST', `/v3/extractions/${encodeURIComponent(runId)}/retry`)
}

export function listExtractionCandidates(
  runId: string,
  filters: CandidateFilters = {},
): Promise<CandidateListResponse> {
  return rest(
    'GET',
    `/v3/extractions/${encodeURIComponent(runId)}/candidates${queryOf({
      status: filters.status,
      target_type: filters.target_type,
      has_validation_errors: filters.has_validation_errors,
      cursor: filters.cursor,
      limit: filters.limit,
    })}`,
  )
}

export function getCandidate(candidateId: string): Promise<CandidateDetailDto> {
  return rest('GET', `/v3/candidates/${encodeURIComponent(candidateId)}`)
}

export function editCandidate(
  candidateId: string,
  input: CandidateEditRequest,
): Promise<CandidateDetailDto> {
  return rest('PATCH', `/v3/candidates/${encodeURIComponent(candidateId)}`, input)
}

export function listSourceCandidates(
  graphId: string,
  query: { target_type: CandidateTargetTypeDto; target_public_id: string },
): Promise<SourceCandidateListResponse> {
  return rest(
    'GET',
    `${base(graphId)}/source-candidates${queryOf({
      target_type: query.target_type,
      target_public_id: query.target_public_id,
    })}`,
  )
}

export function listReviews(
  graphId: string,
  filters: ReviewFilters = {},
): Promise<{ items: CandidateDetailDto[]; next_cursor: string | null }> {
  return rest(
    'GET',
    `${base(graphId)}/reviews${queryOf({
      status: filters.status,
      target_type: filters.target_type,
      has_validation_errors: filters.has_validation_errors,
      min_confidence: filters.min_confidence,
      max_confidence: filters.max_confidence,
      cursor: filters.cursor,
      limit: filters.limit,
    })}`,
  )
}

export function approveReview(
  candidateId: string,
  reason = '',
): Promise<{ decision: string; target_public_id: string | null; reason: string }> {
  return rest('POST', `/v3/reviews/${encodeURIComponent(candidateId)}/approve`, { reason })
}

export function rejectReview(
  candidateId: string,
  reason = '',
): Promise<{ decision: string }> {
  return rest('POST', `/v3/reviews/${encodeURIComponent(candidateId)}/reject`, { reason })
}

export function batchPublish(
  graphId: string,
  candidateIds: string[],
): Promise<{ items: Array<{ decision: string }> }> {
  return rest('POST', `${base(graphId)}/publish`, {
    candidate_ids: candidateIds,
    reason: 'batch approve',
  })
}

export function deprecate(
  graphId: string,
  input: { target_type: CandidateTargetTypeDto; target_public_id: string; reason?: string },
): Promise<void> {
  return rest<void>('POST', `${base(graphId)}/deprecate`, input)
}

export function listPublishRecords(
  graphId: string,
  filters: PublishRecordFilters = {},
): Promise<PublishRecordListResponse> {
  return rest(
    'GET',
    `${base(graphId)}/publish-records${queryOf({
      target_type: filters.target_type,
      target_public_id: filters.target_public_id,
      action: filters.action,
      cursor: filters.cursor,
      limit: filters.limit,
    })}`,
  )
}

export function getPublishRecord(recordId: string): Promise<PublishRecordDetailDto> {
  return rest('GET', `/v3/publish-records/${encodeURIComponent(recordId)}`)
}

/** Restore creates a new version; it never rewrites history (design §6.6). */
export function restorePublishRecord(
  recordId: string,
  input: { reason?: string } = {},
): Promise<{
  publish_record: PublishRecordDto
  target_type: CandidateTargetTypeDto
  target_public_id: string
  version: number
}> {
  return rest('POST', `/v3/publish-records/${encodeURIComponent(recordId)}/restore`, input)
}

const HISTORY_PATHS: Record<CandidateTargetTypeDto, string> = {
  entity: 'entities',
  relation: 'relations',
  fact: 'facts',
  event: 'events',
}

export function getObjectHistory(
  targetType: CandidateTargetTypeDto,
  publicId: string,
): Promise<ObjectHistoryResponse> {
  return rest('GET', `/v3/${HISTORY_PATHS[targetType]}/${encodeURIComponent(publicId)}/history`)
}

/**
 * Hard-deletes a formal object of any target type and writes a `delete` publish
 * record retaining snapshot_before (so it can be restored); reason optional.
 * Relations are hard-deleted per Task 2.5 — this is not a soft delete/tombstone.
 */
export function deleteObject(
  targetType: CandidateTargetTypeDto,
  publicId: string,
  reason?: string,
): Promise<void> {
  return rest<void>(
    'DELETE',
    `/v3/${HISTORY_PATHS[targetType]}/${encodeURIComponent(publicId)}${queryOf({ reason })}`,
  )
}

export interface GraphDocumentNode {
  id: string
  parent_id: string | null
  document_id: string | null
  name: string
  is_dir: boolean
  created_at: string
}

/** Documents of a graph live in the graph's own knowledge space. */
export function listGraphDocuments(namespaceId: string): Promise<{ items: GraphDocumentNode[] }> {
  return rest('GET', `/v3/documents/tree${queryOf({ namespace_id: namespaceId })}`)
}

export function uploadGraphDocument(
  namespaceId: string,
  file: File,
  onProgress?: (progress: { loaded: number; total: number }) => void,
): Promise<{ document: { id: string; title: string }; parse_status: string }> {
  const form = new FormData()
  form.append('namespace_id', namespaceId)
  form.append('title', file.name)
  form.append('file', file)
  return uploadWithProgress('/v3/documents', form, onProgress)
}

export function previewGraphImport(
  graphId: string,
  text: string,
): Promise<GraphImportPreviewResponse> {
  return rest('POST', `${base(graphId)}/import/preview`, { text })
}

export function previewGraphImportFile(
  graphId: string,
  file: File,
): Promise<GraphImportPreviewResponse> {
  const form = new FormData()
  form.append('file', file)
  return multipart(`${base(graphId)}/import/preview`, form)
}

export function bulkImportGraph(
  graphId: string,
  items: GraphImportItem[],
): Promise<GraphImportBulkResponse> {
  return rest('POST', `${base(graphId)}/import/bulk`, { items })
}
