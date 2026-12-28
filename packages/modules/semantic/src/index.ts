export type { KnowledgeStatus, Visibility } from "./domain/status.js";
export type { GraphStatus, KnowledgeGraph } from "./domain/graph.js";
export { normalizeEntityName, entityContentHash, entityEmbeddingText } from "./domain/entity.js";
export type { AliasSource, Entity, EntityAlias, EntityContent } from "./domain/entity.js";
export type { Relation } from "./domain/relation.js";
export { formatFactValue } from "./domain/fact.js";
export type { Fact, FactValue } from "./domain/fact.js";
export type { KnowledgeEvent } from "./domain/event.js";
export type {
  Ontology,
  OntologyClass,
  OntologyFamily,
  OntologyLayer,
  OntologyProperty,
  OntologyPropertyType,
  OntologyRelation,
  OntologyVersionStatus,
} from "./domain/ontology.js";
export type {
  EffectiveOntologyVersion,
  EffectiveOntologyVersionMember,
  GraphOntologyBindingEvent,
  OntologyBindingChangeKind,
  ResolvedOntologyView,
} from "./domain/effective-ontology.js";
export {
  mergeOntologyLayers,
  isResolvedOntologyView,
  normalizeResolvedOntologyView,
  isEmptyValue,
  matchesPropertyType,
  matchesEnum,
  classAncestryKeys,
  effectiveProperties,
  isDescendantOf,
  RESOLVED_ONTOLOGY_SCHEMA_VERSION,
} from "./domain/ontology-resolution.js";
export {
  ONTOLOGY_RULE_SCHEMA_VERSION,
  parseOntologyRule,
  validateRuleAgainstView,
  entityRuleViolations,
  relationRuleViolations,
  factRuleViolations,
} from "./domain/ontology-rules.js";
export type {
  ComparisonOp,
  ConditionOp,
  OntologyLayerRule,
  OntologyRule,
  OntologyRuleKind,
  RelationRuleFacts,
  ResolvedRule,
  RuleSaveError,
  RuleSeverity,
  RuleViolation,
} from "./domain/ontology-rules.js";
export type {
  OntologyItemSource,
  OntologyLayerClass,
  OntologyLayerDefinition,
  OntologyLayerProperty,
  OntologyLayerRelation,
  OntologyLayerRemovals,
  ResolvedClass,
  ResolvedOntologyMember,
  ResolvedProperty,
  ResolvedRelation,
} from "./domain/ontology-resolution.js";
export type {
  ChangeAction,
  EntityOperation,
  EntityOperationChange,
  EntityOperationStatus,
  EntityOperationTargetType,
  EntityOperationType,
  OperationObjectState,
  RevertStatus,
  TargetRef,
} from "./domain/entity-operations.js";
export {
  OPERATION_STATE_SCHEMA_VERSION,
  TARGET_TYPE_LOCK_ORDER,
  stateDiff,
  statesEqual,
} from "./domain/entity-operations.js";
export { intervalsOverlap, isValidAt } from "./domain/validity.js";
export {
  isRecordedHit,
  recordedIntervalsOverlap,
  selectRevisions,
  validateEffectiveInterval,
} from "./domain/revisions.js";
export type {
  RevisionChangeKind,
  RevisionRecord,
  RevisionTargetType,
} from "./domain/revisions.js";

export { EntityService } from "./application/entity-service.js";
export type { AddAliasInput, CreateEntityInput } from "./application/entity-service.js";
export { EventService } from "./application/event-service.js";
export type {
  CreateEventInput,
  DeprecateEventInput,
  EventDetail,
  UpdateEventInput,
} from "./application/event-service.js";
export { FactService } from "./application/fact-service.js";
export type {
  CreateFactInput,
  DeprecateFactInput,
  FactDetail,
  UpdateFactInput,
} from "./application/fact-service.js";
export { GraphTemporalService } from "./application/graph-temporal-service.js";
export type {
  NodeTimeline,
  TemporalNodeDetail,
  TemporalQuery,
} from "./application/graph-temporal-service.js";
export { GraphConflictService } from "./application/graph-conflict-service.js";
export type {
  ConflictAction,
  ConflictCenter,
  ResolveConflictInput,
  ResolveConflictResult,
} from "./application/graph-conflict-service.js";
export type {
  KnowledgeTransactions,
  KnowledgeWriteScope,
  PublishRecordAction,
  PublishRecordInput,
} from "./application/knowledge-transactions.js";
export { OntologyService } from "./application/ontology-service.js";
export { OntologyManagementService } from "./application/ontology-management-service.js";
export type {
  DetailClass,
  DetailRelation,
  DetailRule,
  OntologyDetail,
  ValidateReport,
} from "./application/ontology-management-service.js";
export type {
  ManagedClass,
  ManagedFamily,
  ManagedProperty,
  ManagedRelation,
  ManagedRule,
  ManagedStatus,
  ManagedSummary,
  ManagedVersion,
  ManagedVersionChainEntry,
  OntologyManagementRepository,
  OntologyManagementTransactions,
  PublishImpact,
} from "./application/ontology-management-ports.js";
export { assertNoRuleViolations } from "./application/ontology-validation.js";
export { OntologyResolver } from "./application/ontology-resolver.js";
export type {
  EffectiveOntologyView,
  OntologyResolutionStore,
  OntologyResolverPort,
} from "./application/ontology-resolver.js";
export { GraphService } from "./application/graph-service.js";
export type { CreateGraphInput } from "./application/graph-service.js";
export { ObjectHistoryService } from "./application/object-history-service.js";
export type {
  HistoryTargetType,
  ObjectHistory,
  ObjectHistoryOperation,
  ObjectHistoryRepository,
} from "./application/object-history-service.js";
export { GraphImportService } from "./application/graph-import-service.js";
export type { GraphImportServiceDeps } from "./application/graph-import-service.js";
export { graphImportItemsFromExport, parseGraphExtraction } from "./domain/graph-import.js";
export type { GraphExportProjection, GraphImportResolved } from "./domain/graph-import.js";
export { GraphOntologyService } from "./application/graph-ontology-service.js";
export type { GraphOntologyView, GraphTagView } from "./application/graph-ontology-service.js";
export { EovBindingService } from "./application/eov-binding-service.js";
export { EovBackfillService } from "./application/eov-backfill.js";
export type { BackfillResult } from "./application/eov-backfill.js";
export type {
  BindingChangeResult,
  BindingGraphContext,
  EffectiveOntologyBindingPort,
  EovBindingHistoryEntry,
  EovBindingRepository,
  EovCandidate,
  EovGraphView,
  EovSourceLabel,
  EovViewMember,
  StoredEov,
  UpgradeAffected,
  UpgradeBlocker,
  UpgradeCandidateMember,
  UpgradeImpact,
} from "./application/graph-binding-ports.js";
export { GraphQueryService } from "./application/graph-query-service.js";
export { GraphChatReader } from "./application/graph-chat-reader.js";
export type {
  GraphChatBundle,
  GraphChatEvidence,
  GraphChatNode,
  GraphChatReaderInput,
  GraphChatRelation,
} from "./application/graph-chat-reader.js";
export type {
  GraphDirection,
  GraphEvidenceView,
  GraphNodeDetail,
  GraphQueryRepository,
  GraphSubgraph,
  NeighborInput,
  NodeListInput,
  PublishRecordView,
  RelationConflictPair,
  RelationListInput,
} from "./application/graph-query-ports.js";
export { GraphPathService } from "./application/graph-path-service.js";
export type { GraphPathResult } from "./application/graph-path-service.js";
export { GraphBulkService } from "./application/graph-bulk-service.js";
export type {
  BulkAffected,
  BulkFailure,
  BulkItemCheck,
  BulkPreviewItem,
  GraphBulkInput,
  GraphBulkServiceDeps,
} from "./application/graph-bulk-service.js";
export { GraphExportService, graphExportCsv } from "./application/graph-export-service.js";
export type {
  GraphExploreRepository,
  GraphExportData,
  GraphExportInput,
  GraphPathInput,
  GraphPathRow,
  GraphSubgraphInput,
} from "./application/graph-query-ports.js";
export type {
  GraphRepository,
  GraphScope,
  GraphTemplate,
  GraphTransactions,
  NewGraph,
} from "./application/graph-ports.js";
export { RelationService } from "./application/relation-service.js";
export { RecognitionService } from "./application/recognition-service.js";
export type {
  RecognitionGateway,
  RecognitionResult,
  RecognizedGraphProperty,
  RecognizedGraphTag,
} from "./application/recognition-service.js";
export type { CreateRelationInput } from "./application/relation-service.js";
export { ResolutionService } from "./application/resolution-service.js";
export type {
  CandidateDecision,
  CandidateStatus,
  ResolutionCandidateView,
  ResolutionEntitySummary,
  ResolutionRepository,
  ResolutionScope,
  ResolutionTransactions,
  UpsertCandidateInput,
} from "./application/resolution-ports.js";
export { ResolutionMatcher } from "./application/resolution-matcher.js";
export type {
  ResolutionEmbeddingLookup,
  ResolutionLlmDeps,
  ResolutionMatchDataPort,
  ResolutionMatchInput,
  ResolutionMatcherOptions,
} from "./application/resolution-matcher.js";
export { ResolutionGenerationService } from "./application/resolution-generation.js";
export type {
  ResolutionEnqueuer,
  ResolutionGenerateResult,
  ResolutionGenerationDeps,
  ResolutionGraphLookup,
} from "./application/resolution-generation.js";
export { registerResolutionConsumers } from "./application/resolution-consumers.js";
export type { ResolutionTrigger } from "./application/resolution-consumers.js";
export {
  createResolutionEnqueuer,
  RESOLVE_JOB_TYPE,
  RESOLVE_QUEUE,
} from "./application/resolution-enqueuer.js";
export { GraphIndexService } from "./application/graph-index-service.js";
export type {
  GraphIndexEmbeddingSource,
  GraphIndexStatus,
} from "./application/graph-index-service.js";
export { GraphSearchService } from "./application/graph-search-service.js";
export { GRAPH_SEARCH_KINDS } from "./application/graph-search-port.js";
export type {
  GraphEvidenceRow,
  GraphKeywordHit,
  GraphKeywordQuery,
  GraphScanTarget,
  GraphSearchEvidence,
  GraphSearchHit,
  GraphSearchKind,
  GraphSearchMode,
  GraphSearchParams,
  GraphSearchPort,
  GraphSearchRepository,
  GraphSearchResult,
  GraphSearchVectorStore,
  GraphVectorHit,
  GraphVectorNeighborQuery,
  GraphVectorRow,
  GraphVectorTarget,
  GraphVectorUpsert,
} from "./application/graph-search-port.js";
export { loadTargetSnapshot } from "./application/graph-index-targets.js";
export type {
  GraphTargetRepositories,
  GraphTargetSnapshot,
} from "./application/graph-index-targets.js";
export {
  eventContentHash,
  eventEmbeddingText,
  factContentHash,
  factEmbeddingText,
  relationContentHash,
  relationEmbeddingText,
} from "./domain/graph-search-content.js";
export {
  GraphIndexVerifyService,
  GRAPH_INDEX_VERIFY_JOB_TYPE,
  GRAPH_INDEX_VERIFY_QUEUE,
  rebuildGraphIndex,
} from "./application/graph-index-verify.js";
export type { GraphIndexVerifySummary } from "./application/graph-index-verify.js";
export {
  createGraphIndexEnqueuer,
  GRAPH_INDEX_JOB_TYPE,
  GRAPH_INDEX_QUEUE,
} from "./application/graph-index-enqueuer.js";
export type { GraphIndexEnqueuer } from "./application/graph-index-enqueuer.js";
export { registerGraphIndexConsumers } from "./application/graph-index-consumers.js";
export type { GraphIndexRelationEndpoints } from "./application/graph-index-consumers.js";
export {
  EXPLANATION_SCHEMA_VERSION,
  MATCHER_VERSION,
  RESOLUTION_PROMPT_VERSION,
  canonicalJson,
  decodeExplanation,
  encodeExplanation,
} from "./domain/resolution-match.js";
export type {
  CandidateExplanation,
  MatchEntitySnapshot,
  NeighborRef,
  ResolutionMethod,
} from "./domain/resolution-match.js";
export { EntityOperationService } from "./application/entity-operation-service.js";
export type {
  AppendRevisionInput,
  EntityRevisionStorePort,
  RevisionWriter,
} from "./application/entity-revision-store.js";
export { GraphEventPublisher } from "./application/graph-event-publisher.js";
export type {
  AffectedChange,
  EntityOperationPort,
  EntityOperationRepository,
  EntityOperationResult,
  EntityOperationRunOptions,
  EntityOperationScope,
  EntityOperationTransactions,
  MergeInput,
  OperationHistoryEntry,
  RevertConflict,
  RevertInput,
  RevertResult,
  SplitInput,
  SplitSelection,
} from "./application/entity-operation-ports.js";
export type {
  ClassRef,
  EntityRepository,
  EntityTransactions,
  EntityWriteScope,
  EventRepository,
  EventRevisionQuery,
  EventRevisionView,
  EventUpdateInput,
  FactConflict,
  FactPropertyRef,
  FactRepository,
  FactRevisionQuery,
  FactRevisionView,
  FactUpdateInput,
  KnowledgeStatusInput,
  NewAlias,
  NewEntity,
  NewEvent,
  NewFact,
  NewRelation,
  OntologyPort,
  OntologyRepository,
  OntologySummary,
  Page,
  ReadAcl,
  ReadScope,
  RelationRepository,
  RelationTransactions,
  RelationTypeRef,
  RelationWriteScope,
  SourceCandidateItem,
  SourceCandidateReader,
  ValidationError,
  ValidationResult,
} from "./application/ports.js";

export {
  validateCandidateAgainstEov,
} from "./application/candidate-validation.js";
export type {
  CandidatePayloadShape,
  CandidateValidationInput,
  CandidateValidationOutput,
} from "./application/candidate-validation.js";
export { createExtractionCandidateValidator } from "./infrastructure/extraction-candidate-validator.js";

export {
  PostgresEntityRepository,
  PostgresEntityTransactions,
} from "./infrastructure/postgres-entity.repository.js";
export { PostgresEovBindingRepository } from "./infrastructure/postgres-eov-binding.repository.js";
export { PostgresEventRepository } from "./infrastructure/postgres-event.repository.js";
export { PostgresFactRepository } from "./infrastructure/postgres-fact.repository.js";
export { PostgresEntityRevisionStore } from "./infrastructure/postgres-entity-revision.store.js";
export { PostgresKnowledgeTransactions } from "./infrastructure/postgres-knowledge.transactions.js";
export { PostgresObjectHistoryRepository } from "./infrastructure/postgres-object-history.repository.js";
export { PostgresGraphQueryRepository } from "./infrastructure/postgres-graph-query.repository.js";
export { PostgresOntologyRepository } from "./infrastructure/postgres-ontology.repository.js";
export {
  PostgresOntologyManagementRepository,
  PostgresOntologyManagementTransactions,
} from "./infrastructure/postgres-ontology-management.repository.js";
export { PostgresOntologyResolutionStore } from "./infrastructure/postgres-ontology-resolver.js";
export {
  PostgresRelationRepository,
  PostgresRelationTransactions,
} from "./infrastructure/postgres-relation.repository.js";
export { PostgresGraphSearchRepository } from "./infrastructure/postgres-graph-search.repository.js";
export {
  createGraphDirectory,
  createOntologyReader,
} from "./infrastructure/graph-directory.js";
export type {
  GraphDirectory,
  GraphDirectoryEntry,
  OntologyReader,
  OntologyVocabulary,
  VocabularyClass,
  VocabularyProperty,
  VocabularyRelation,
} from "./infrastructure/graph-directory.js";
export { createGraphPublicationWriter } from "./infrastructure/graph-publication.writer.js";
export { createPublishRecordRestorer } from "./infrastructure/publish-record-restorer.js";
export type {
  RestoreInput,
  RestoreOutcome,
  RestoredRecord,
} from "./infrastructure/publish-record-restorer.js";
export { createGraphChatReader } from "./infrastructure/graph-chat.reader.js";
export type {
  PublishCandidateInput,
  PublishOutcome,
  PublishedObject,
} from "./infrastructure/graph-publication.writer.js";
export {
  PostgresResolutionRepository,
  PostgresResolutionTransactions,
} from "./infrastructure/postgres-resolution.repository.js";
export { PostgresResolutionMatchData } from "./infrastructure/postgres-resolution-match.repository.js";
export { createResolutionGeneration } from "./infrastructure/resolution-generation.factory.js";

export { createGraphSearchPort, createSemanticModule } from "./module.js";
export type { SemanticModuleDeps } from "./module.js";
export { registerGraphSearchRoutes } from "./interfaces/graph-search.routes.js";
export type { GraphSearchRouteDeps } from "./interfaces/graph-search.routes.js";
export { semanticGraphManifest } from "./plugins/semantic-graph-plugin.js";
export { registerRecognitionRoutes } from "./interfaces/recognition.routes.js";
export type { RecognitionRouteDeps } from "./interfaces/recognition.routes.js";
export { registerHistoryRoutes } from "./interfaces/history.routes.js";
export type { HistoryRouteDeps } from "./interfaces/history.routes.js";
export { registerOntologyRoutes } from "./interfaces/ontology.routes.js";
export type { OntologyRouteDeps } from "./interfaces/ontology.routes.js";
export type {
  Authenticator,
  Authorizer,
  NamespaceDirectory,
  ReadableNamespaces,
} from "./interfaces/http.js";
