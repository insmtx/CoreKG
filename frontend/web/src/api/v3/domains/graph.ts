import type {
  ConflictCenterResponse,
  EntityAliasListResponse,
  EntityAliasResponse,
  EventDetailResponse,
  EventListResponse,
  EventResponse,
  EventRevisionListResponse,
  EventRevisionResponse,
  EventUpdateRequest,
  FactDetailResponse,
  FactListResponse,
  FactResponse,
  FactRevisionListResponse,
  FactRevisionResponse,
  FactUpdateRequest,
  GraphEvidenceDto,
  GraphImportBulkResponse,
  GraphImportItem,
  GraphImportPreviewResponse,
  KnowledgeDeprecateRequest,
  NodeTimelineResponse,
  ResolveConflictRequest,
  ResolveConflictResponse,
} from '@corekg/contracts'
import { multipart, queryOf, rest, uploadWithProgress } from '../client'

export interface GraphSummary {
  public_id: string
  name: string
  description: string
  status: 'draft' | 'active' | 'archived'
  namespace_id: string
  ontology: { public_id: string; version: number }
  created_at: string
  updated_at: string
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

export interface ExtractionRun {
  public_id: string
  status: string
  block_total: number
  block_done: number
  failed_blocks: number[]
  failures: unknown[]
  error: string
  created_at: string
  updated_at: string
}

export interface ReviewEvidence {
  public_id: string
  content: string
  page: number | null
  document_id: string | null
}

export interface ReviewCandidate {
  public_id: string
  target_type: 'entity' | 'relation'
  payload: Record<string, unknown>
  confidence: number | null
  evidence: ReviewEvidence[]
  status: string
}

export interface ReviewFilters {
  target_type?: 'entity' | 'relation'
  min_confidence?: number
  max_confidence?: number
  limit?: number
}

export interface PublishRecord {
  public_id: string
  target_type: string
  target_id: number
  target_public_id: string
  version: number
  action: 'publish' | 'deprecate'
  published_by: number | null
  evidence_ids: number[]
  reason: string
  created_at: string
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
  input: { name?: string; description?: string },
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
    `${base(graphId)}/nodes${toQuery({
      q: query.q,
      tag_id: query.tagId,
      tag_ids: query.tagIds?.join(','),
      as_of: query.asOf,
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
    `${base(graphId)}/nodes/${encodeURIComponent(nodeId)}${toQuery({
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
    `${base(graphId)}/nodes/${encodeURIComponent(nodeId)}/timeline${toQuery({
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
    `${base(graphId)}/nodes/${encodeURIComponent(nodeId)}/neighbors${toQuery(query)}`,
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

export function listRelations(
  graphId: string,
  query: { subject?: string; object?: string; typeId?: number; q?: string; limit?: number } = {},
): Promise<Page<GraphRelation>> {
  return rest<Page<GraphRelation>>(
    'GET',
    `${base(graphId)}/relations${toQuery({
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
  input: { name?: string; properties?: Record<string, unknown> },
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
  input: {
    type_id?: number
    properties?: Record<string, unknown>
    valid_from?: string
    valid_to?: string | null
  },
): Promise<GraphRelation> {
  return rest<GraphRelation>(
    'PATCH',
    `${base(graphId)}/relations/${encodeURIComponent(relationId)}`,
    input,
  )
}

export function triggerExtraction(
  graphId: string,
  input: { document_ids?: string[] } = {},
): Promise<{ items: ExtractionRun[] }> {
  return rest('POST', `${base(graphId)}/extractions`, input)
}

export function listExtractions(graphId: string): Promise<{ items: ExtractionRun[] }> {
  return rest('GET', `${base(graphId)}/extractions`)
}

export function listCandidates(runId: string): Promise<{ items: ReviewCandidate[] }> {
  return rest('GET', `/v3/extractions/${encodeURIComponent(runId)}/candidates`)
}

export function listReviews(
  graphId: string,
  filters: ReviewFilters = {},
): Promise<{ items: ReviewCandidate[] }> {
  return rest(
    'GET',
    `${base(graphId)}/reviews${toQuery({
      target_type: filters.target_type,
      min_confidence: filters.min_confidence,
      max_confidence: filters.max_confidence,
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
  input: { target_type: 'entity' | 'relation'; target_public_id: string; reason?: string },
): Promise<void> {
  return rest<void>('POST', `${base(graphId)}/deprecate`, input)
}

export function listPublishRecords(graphId: string): Promise<{ items: PublishRecord[] }> {
  return rest('GET', `${base(graphId)}/publish-records`)
}

function toQuery(input: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined && value !== '') {
      params.set(key, String(value))
    }
  }
  const encoded = params.toString()
  return encoded === '' ? '' : `?${encoded}`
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
  return rest('GET', `/v3/documents/tree${toQuery({ namespace_id: namespaceId })}`)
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
