import {
  ontologyClassCreateSchema,
  ontologyClassUpdateSchema,
  ontologyCreateSchema,
  ontologyLayerSchema,
  ontologyRelationCreateSchema,
  ontologyRelationUpdateSchema,
  ontologyRuleCreateSchema,
  ontologyRuleUpdateSchema,
  ontologyUpdateSchema,
  type OntologyClassDto,
  type OntologyDetailDto,
  type OntologyImpactDto,
  type OntologyItemSourceDto,
  type OntologyPropertyInputDto,
  type OntologyRelationDto,
  type OntologyRuleEntryDto,
  type OntologySummaryDto,
  type OntologyValidateResponse,
} from "@corekg/contracts";
import { AppError, type AppServer } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { OntologyItemSource } from "../domain/ontology-resolution.js";
import type {
  DetailClass,
  DetailRelation,
  DetailRule,
  OntologyDetail,
  OntologyManagementService,
  ValidateReport,
} from "../application/ontology-management-service.js";
import type { ManagedSummary, ManagedVersion, PropertyInput, PublishImpact } from "../application/ontology-management-ports.js";
import { type Authenticator, parseBody, pathParam, queryBool, queryString } from "./http.js";

export interface OntologyRouteDeps {
  ontologies: OntologyManagementService;
  authenticator: Authenticator;
}

/**
 * Versioned ontology management (task 2.1, design §6.1). Org-level resource:
 * `authenticate` only — reads see global platform/industry plus own-org customer
 * families; writes are caller-org customer drafts enforced in the service.
 */
export function registerOntologyRoutes(app: AppServer, deps: OntologyRouteDeps): void {
  const { authenticate, principalOf } = deps.authenticator;
  const orgOf = (request: Parameters<typeof principalOf>[0]): Id => principalOf(request).orgId;

  app.get("/v3/ontologies", { preHandler: authenticate }, async (request) => {
    const layerRaw = queryString(request, "layer");
    const layer = layerRaw === undefined ? undefined : ontologyLayerSchema.safeParse(layerRaw);
    if (layer !== undefined && !layer.success) {
      throw new AppError("invalid_argument", 400, "layer must be platform, industry or customer");
    }
    const items = await deps.ontologies.list(orgOf(request), {
      ...(layer === undefined ? {} : { layer: layer.data }),
      ...(queryString(request, "parent_family_id") === undefined
        ? {}
        : { parentFamilyPublicId: queryString(request, "parent_family_id")! }),
      includeArchived: queryBool(request, "include_archived") ?? false,
    });
    return { items: items.map(summaryDto) };
  });

  app.post("/v3/ontologies", { preHandler: authenticate }, async (request) => {
    const body = parseBody(ontologyCreateSchema, request.body);
    const caller = principalOf(request);
    const version = await deps.ontologies.create(caller.orgId, caller.userId, {
      name: body.name,
      ...(body.description === undefined ? {} : { description: body.description }),
      ...(body.parent_family_id === undefined ? {} : { parentFamilyPublicId: body.parent_family_id }),
      ...(body.layer === undefined ? {} : { layer: body.layer }),
    });
    return detailResponse(await deps.ontologies.get(caller.orgId, version.publicId));
  });

  app.get("/v3/ontologies/:id", { preHandler: authenticate }, async (request) => {
    return detailResponse(await deps.ontologies.get(orgOf(request), pathParam(request, "id")));
  });

  app.patch("/v3/ontologies/:id", { preHandler: authenticate }, async (request) => {
    const body = parseBody(ontologyUpdateSchema, request.body);
    const orgId = orgOf(request);
    const publicId = pathParam(request, "id");
    const version = await deps.ontologies.patch(orgId, publicId, {
      ...(body.name === undefined ? {} : { name: body.name }),
      ...(body.description === undefined ? {} : { description: body.description }),
      ...(body.parent_family_id === undefined ? {} : { parentFamilyPublicId: body.parent_family_id }),
    });
    return detailResponse(await deps.ontologies.get(orgId, version.publicId));
  });

  app.delete("/v3/ontologies/:id", { preHandler: authenticate }, async (request) => {
    await deps.ontologies.remove(orgOf(request), pathParam(request, "id"));
    return null;
  });

  app.post("/v3/ontologies/:id/drafts", { preHandler: authenticate }, async (request) => {
    const caller = principalOf(request);
    const version = await deps.ontologies.clone(caller.orgId, caller.userId, pathParam(request, "id"));
    return detailResponse(await deps.ontologies.get(caller.orgId, version.publicId));
  });

  app.post("/v3/ontologies/:id/validate", { preHandler: authenticate }, async (request) => {
    return validateResponse(await deps.ontologies.validate(orgOf(request), pathParam(request, "id")));
  });

  app.get("/v3/ontologies/:id/impact", { preHandler: authenticate }, async (request) => {
    return impactDto(await deps.ontologies.impact(orgOf(request), pathParam(request, "id")));
  });

  app.post("/v3/ontologies/:id/publish", { preHandler: authenticate }, async (request) => {
    const caller = principalOf(request);
    const version = await deps.ontologies.publish(caller.orgId, pathParam(request, "id"));
    return detailResponse(await deps.ontologies.get(caller.orgId, version.publicId));
  });

  // ---- Child collections (effective items with inheritance markers) ----

  app.get("/v3/ontologies/:id/classes", { preHandler: authenticate }, async (request) => {
    const detail = await deps.ontologies.get(orgOf(request), pathParam(request, "id"));
    return { items: detail.classes.map((cls) => classDto(cls, detail)) };
  });

  app.post("/v3/ontologies/:id/classes", { preHandler: authenticate }, async (request) => {
    const body = parseBody(ontologyClassCreateSchema, request.body);
    const orgId = orgOf(request);
    const publicId = pathParam(request, "id");
    const created = await deps.ontologies.createClass(orgId, publicId, {
      name: body.name,
      ...(body.description === undefined ? {} : { description: body.description }),
      ...(body.parent_key === undefined ? {} : { parentKey: body.parent_key }),
      ...(body.deprecated === undefined ? {} : { deprecated: body.deprecated }),
      ...(body.properties === undefined ? {} : { properties: body.properties.map(propertyInput) }),
    });
    const detail = await deps.ontologies.get(orgId, publicId);
    return classDto(findChild(detail.classes, created.id, "class"), detail);
  });

  app.patch("/v3/ontologies/:id/classes/:classId", { preHandler: authenticate }, async (request) => {
    const body = parseBody(ontologyClassUpdateSchema, request.body);
    const orgId = orgOf(request);
    const publicId = pathParam(request, "id");
    const updated = await deps.ontologies.updateClass(orgId, publicId, childId(request, "classId"), {
      ...(body.name === undefined ? {} : { name: body.name }),
      ...(body.description === undefined ? {} : { description: body.description }),
      ...(body.deprecated === undefined ? {} : { deprecated: body.deprecated }),
      ...(body.properties === undefined ? {} : { properties: body.properties.map(propertyInput) }),
    });
    const detail = await deps.ontologies.get(orgId, publicId);
    return classDto(findChild(detail.classes, updated.id, "class"), detail);
  });

  app.delete("/v3/ontologies/:id/classes/:classId", { preHandler: authenticate }, async (request) => {
    await deps.ontologies.deleteClass(orgOf(request), pathParam(request, "id"), childId(request, "classId"));
    return null;
  });

  app.get("/v3/ontologies/:id/relations", { preHandler: authenticate }, async (request) => {
    const detail = await deps.ontologies.get(orgOf(request), pathParam(request, "id"));
    return { items: detail.relations.map((relation) => relationDto(relation, detail)) };
  });

  app.post("/v3/ontologies/:id/relations", { preHandler: authenticate }, async (request) => {
    const body = parseBody(ontologyRelationCreateSchema, request.body);
    const orgId = orgOf(request);
    const publicId = pathParam(request, "id");
    const created = await deps.ontologies.createRelation(orgId, publicId, {
      name: body.name,
      ...(body.subject_class_key === undefined ? {} : { subjectClassKey: body.subject_class_key }),
      ...(body.object_class_key === undefined ? {} : { objectClassKey: body.object_class_key }),
      ...(body.match_weight === undefined ? {} : { matchWeight: body.match_weight }),
      ...(body.excludes_matching === undefined ? {} : { excludesMatching: body.excludes_matching }),
    });
    const detail = await deps.ontologies.get(orgId, publicId);
    return relationDto(findChild(detail.relations, created.id, "relation"), detail);
  });

  app.patch("/v3/ontologies/:id/relations/:relationId", { preHandler: authenticate }, async (request) => {
    const body = parseBody(ontologyRelationUpdateSchema, request.body);
    const orgId = orgOf(request);
    const publicId = pathParam(request, "id");
    const updated = await deps.ontologies.updateRelation(orgId, publicId, childId(request, "relationId"), {
      ...(body.name === undefined ? {} : { name: body.name }),
      ...(body.match_weight === undefined ? {} : { matchWeight: body.match_weight }),
      ...(body.excludes_matching === undefined ? {} : { excludesMatching: body.excludes_matching }),
    });
    const detail = await deps.ontologies.get(orgId, publicId);
    return relationDto(findChild(detail.relations, updated.id, "relation"), detail);
  });

  app.delete("/v3/ontologies/:id/relations/:relationId", { preHandler: authenticate }, async (request) => {
    await deps.ontologies.deleteRelation(orgOf(request), pathParam(request, "id"), childId(request, "relationId"));
    return null;
  });

  app.get("/v3/ontologies/:id/rules", { preHandler: authenticate }, async (request) => {
    const detail = await deps.ontologies.get(orgOf(request), pathParam(request, "id"));
    return { items: detail.rules.map((rule) => ruleDto(rule, detail)) };
  });

  app.post("/v3/ontologies/:id/rules", { preHandler: authenticate }, async (request) => {
    const body = parseBody(ontologyRuleCreateSchema, request.body);
    const orgId = orgOf(request);
    const publicId = pathParam(request, "id");
    const created = await deps.ontologies.createRule(orgId, publicId, body.severity ?? "error", body.rule);
    const detail = await deps.ontologies.get(orgId, publicId);
    return ruleDto(findChild(detail.rules, created.id, "rule"), detail);
  });

  app.patch("/v3/ontologies/:id/rules/:ruleId", { preHandler: authenticate }, async (request) => {
    const body = parseBody(ontologyRuleUpdateSchema, request.body);
    const orgId = orgOf(request);
    const publicId = pathParam(request, "id");
    const updated = await deps.ontologies.updateRule(orgId, publicId, childId(request, "ruleId"), {
      ...(body.severity === undefined ? {} : { severity: body.severity }),
      ...(body.rule === undefined ? {} : { rule: body.rule }),
    });
    const detail = await deps.ontologies.get(orgId, publicId);
    return ruleDto(findChild(detail.rules, updated.id, "rule"), detail);
  });

  app.delete("/v3/ontologies/:id/rules/:ruleId", { preHandler: authenticate }, async (request) => {
    await deps.ontologies.deleteRule(orgOf(request), pathParam(request, "id"), childId(request, "ruleId"));
    return null;
  });
}

/** Child rows use numeric row ids in paths (baseline §11 Tag/Edge exception). */
function childId(request: { params: unknown }, field: string): Id {
  const raw = pathParam(request, field);
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new AppError("invalid_argument", 400, `${field} must be a positive integer`);
  }
  return value;
}

function findChild<T extends { id: Id }>(items: T[], id: Id, kind: string): T {
  const item = items.find((candidate) => candidate.id === id);
  if (item === undefined) {
    throw new AppError("internal_error", 500, `created ${kind} row missing from effective view`);
  }
  return item;
}

function propertyInput(input: OntologyPropertyInputDto): PropertyInput {
  return {
    name: input.name,
    ...(input.key === undefined ? {} : { key: input.key }),
    type: input.type,
    required: input.required,
    ...(input.enum_values === undefined ? {} : { enumValues: input.enum_values }),
    ...(input.is_identifier === undefined ? {} : { isIdentifier: input.is_identifier }),
  };
}

function summaryDto(summary: ManagedSummary): OntologySummaryDto {
  return {
    public_id: summary.publicId,
    layer: summary.layer,
    name: summary.name,
    version: summary.version,
    status: summary.status,
    family_public_id: summary.familyPublicId,
    parent_family_public_id: summary.parentFamilyPublicId,
    class_count: summary.classCount,
    relation_count: summary.relationCount,
  };
}

function sourceDto(source: OntologyItemSource, detail: OntologyDetail): OntologyItemSourceDto {
  const label = detail.sourceLabels.get(source.ontologyVersionId);
  if (label === undefined) {
    throw new AppError("internal_error", 500, "ontology source version has no public id");
  }
  return {
    layer: source.layer,
    version: source.version,
    ontology_public_id: label.ontologyPublicId,
    family_public_id: label.familyPublicId,
  };
}

function classDto(cls: DetailClass, detail: OntologyDetail): OntologyClassDto {
  return {
    id: cls.id,
    key: cls.key,
    name: cls.name,
    description: cls.description,
    parent_id: cls.parentId,
    parent_key: cls.parentKey,
    deprecated: cls.deprecated,
    inherited: cls.inherited,
    source: sourceDto(cls.source, detail),
    properties: cls.properties.map((property) => ({
      id: property.id,
      key: property.key,
      name: property.name,
      type: property.type,
      required: property.required,
      enum_values: property.enumValues,
      is_identifier: property.isIdentifier,
    })),
  };
}

function relationDto(relation: DetailRelation, detail: OntologyDetail): OntologyRelationDto {
  return {
    id: relation.id,
    key: relation.key,
    name: relation.name,
    subject_class_key: relation.subjectClassKey,
    object_class_key: relation.objectClassKey,
    match_weight: relation.matchWeight,
    excludes_matching: relation.excludesMatching,
    inherited: relation.inherited,
    source: sourceDto(relation.source, detail),
  };
}

function ruleDto(rule: DetailRule, detail: OntologyDetail): OntologyRuleEntryDto {
  return {
    id: rule.id,
    severity: rule.severity,
    rule: rule.rule,
    inherited: rule.inherited,
    source: sourceDto(rule.source, detail),
  };
}

function versionMeta(version: ManagedVersion) {
  return {
    public_id: version.publicId,
    layer: version.layer,
    name: version.name,
    description: version.description,
    version: version.version,
    status: version.status,
    published_at: version.publishedAt === null ? null : version.publishedAt.toISOString(),
  };
}

function detailResponse(detail: OntologyDetail): OntologyDetailDto {
  return {
    ...versionMeta(detail.version),
    family: {
      public_id: detail.family.publicId,
      layer: detail.family.layer,
      name: detail.family.name,
      description: detail.family.description,
    },
    parent_family:
      detail.parentFamily === null
        ? null
        : {
            public_id: detail.parentFamily.publicId,
            layer: detail.parentFamily.layer,
            name: detail.parentFamily.name,
            description: detail.parentFamily.description,
          },
    version_chain: detail.versionChain.map((entry) => ({
      public_id: entry.publicId,
      version: entry.version,
      status: entry.status,
    })),
    classes: detail.classes.map((cls) => classDto(cls, detail)),
    relations: detail.relations.map((relation) => relationDto(relation, detail)),
    rules: detail.rules.map((rule) => ruleDto(rule, detail)),
  };
}

function impactDto(impact: PublishImpact): OntologyImpactDto {
  return {
    blocked: impact.blocked,
    blockers: impact.blockers,
    affected: {
      entity_count: impact.affected.entityCount,
      relation_count: impact.affected.relationCount,
      fact_count: impact.affected.factCount,
      event_count: impact.affected.eventCount,
      samples: impact.affected.samples,
    },
  };
}

function validateResponse(report: ValidateReport): OntologyValidateResponse {
  return {
    valid: report.valid,
    errors: report.errors,
    warnings: report.warnings,
    impact: report.impact === null ? null : impactDto(report.impact),
  };
}