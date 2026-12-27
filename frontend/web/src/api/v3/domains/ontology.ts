import type {
  OntologyBindingChangeResponse,
  OntologyClassCreateRequest,
  OntologyClassDto,
  OntologyClassUpdateRequest,
  OntologyCreateRequest,
  OntologyDetailDto,
  OntologyGraphViewResponse,
  OntologyImpactDto,
  OntologyListResponse,
  OntologyRelationCreateRequest,
  OntologyRelationDto,
  OntologyRelationUpdateRequest,
  OntologyRuleCreateRequest,
  OntologyRuleEntryDto,
  OntologyRuleUpdateRequest,
  OntologyUpdateRequest,
  OntologyUpgradeAcceptRequest,
  OntologyUpgradePreviewResponse,
  OntologyUpgradeRollbackRequest,
  OntologyValidateResponse,
} from '@corekg/contracts'
import { queryOf, rest } from '../client'

/** Versioned ontology management (org-level; customer drafts are writable). */
export function listOntologies(
  query: { layer?: 'platform' | 'industry' | 'customer'; includeArchived?: boolean } = {},
): Promise<OntologyListResponse> {
  return rest(
    'GET',
    `/v3/ontologies${queryOf({
      layer: query.layer,
      include_archived: query.includeArchived === true ? true : undefined,
    })}`,
  )
}

export function createOntology(body: OntologyCreateRequest): Promise<OntologyDetailDto> {
  return rest('POST', '/v3/ontologies', body)
}

export function getOntology(publicId: string): Promise<OntologyDetailDto> {
  return rest('GET', `/v3/ontologies/${encodeURIComponent(publicId)}`)
}

export function patchOntology(publicId: string, body: OntologyUpdateRequest): Promise<OntologyDetailDto> {
  return rest('PATCH', `/v3/ontologies/${encodeURIComponent(publicId)}`, body)
}

export function deleteOntology(publicId: string): Promise<void> {
  return rest('DELETE', `/v3/ontologies/${encodeURIComponent(publicId)}`)
}

/** Clone a published/archived version into a new editable customer draft. */
export function cloneOntologyDraft(publicId: string): Promise<OntologyDetailDto> {
  return rest('POST', `/v3/ontologies/${encodeURIComponent(publicId)}/drafts`)
}

export function validateOntology(publicId: string): Promise<OntologyValidateResponse> {
  return rest('POST', `/v3/ontologies/${encodeURIComponent(publicId)}/validate`)
}

export function getOntologyImpact(publicId: string): Promise<OntologyImpactDto> {
  return rest('GET', `/v3/ontologies/${encodeURIComponent(publicId)}/impact`)
}

export function publishOntology(publicId: string): Promise<OntologyDetailDto> {
  return rest('POST', `/v3/ontologies/${encodeURIComponent(publicId)}/publish`)
}

// ---- Child CRUD (numeric row ids per the baseline §11 exception) ----

export function createOntologyClass(publicId: string, body: OntologyClassCreateRequest): Promise<OntologyClassDto> {
  return rest('POST', `/v3/ontologies/${encodeURIComponent(publicId)}/classes`, body)
}

export function patchOntologyClass(
  publicId: string,
  classId: number,
  body: OntologyClassUpdateRequest,
): Promise<OntologyClassDto> {
  return rest('PATCH', `/v3/ontologies/${encodeURIComponent(publicId)}/classes/${classId}`, body)
}

export function deleteOntologyClass(publicId: string, classId: number): Promise<void> {
  return rest('DELETE', `/v3/ontologies/${encodeURIComponent(publicId)}/classes/${classId}`)
}

export function createOntologyRelation(
  publicId: string,
  body: OntologyRelationCreateRequest,
): Promise<OntologyRelationDto> {
  return rest('POST', `/v3/ontologies/${encodeURIComponent(publicId)}/relations`, body)
}

export function patchOntologyRelation(
  publicId: string,
  relationId: number,
  body: OntologyRelationUpdateRequest,
): Promise<OntologyRelationDto> {
  return rest('PATCH', `/v3/ontologies/${encodeURIComponent(publicId)}/relations/${relationId}`, body)
}

export function deleteOntologyRelation(publicId: string, relationId: number): Promise<void> {
  return rest('DELETE', `/v3/ontologies/${encodeURIComponent(publicId)}/relations/${relationId}`)
}

export function createOntologyRule(publicId: string, body: OntologyRuleCreateRequest): Promise<OntologyRuleEntryDto> {
  return rest('POST', `/v3/ontologies/${encodeURIComponent(publicId)}/rules`, body)
}

export function patchOntologyRule(
  publicId: string,
  ruleId: number,
  body: OntologyRuleUpdateRequest,
): Promise<OntologyRuleEntryDto> {
  return rest('PATCH', `/v3/ontologies/${encodeURIComponent(publicId)}/rules/${ruleId}`, body)
}

export function deleteOntologyRule(publicId: string, ruleId: number): Promise<void> {
  return rest('DELETE', `/v3/ontologies/${encodeURIComponent(publicId)}/rules/${ruleId}`)
}

// ---- Graph effective-ontology view + upgrade lifecycle ----

export function getGraphOntologyView(graphId: string): Promise<OntologyGraphViewResponse> {
  return rest('GET', `/v3/graphs/${encodeURIComponent(graphId)}/ontology-view`)
}

export function previewGraphOntologyUpgrade(graphId: string): Promise<OntologyUpgradePreviewResponse> {
  return rest('GET', `/v3/graphs/${encodeURIComponent(graphId)}/ontology-upgrades`)
}

export function acceptGraphOntologyUpgrade(
  graphId: string,
  body: OntologyUpgradeAcceptRequest,
): Promise<OntologyBindingChangeResponse> {
  return rest('POST', `/v3/graphs/${encodeURIComponent(graphId)}/ontology-upgrades/accept`, body)
}

export function rollbackGraphOntologyUpgrade(
  graphId: string,
  body: OntologyUpgradeRollbackRequest,
): Promise<OntologyBindingChangeResponse> {
  return rest('POST', `/v3/graphs/${encodeURIComponent(graphId)}/ontology-upgrades/rollback`, body)
}
