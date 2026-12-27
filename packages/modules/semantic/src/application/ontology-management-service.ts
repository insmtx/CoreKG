import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { OntologyLayer } from "../domain/ontology.js";
import {
  effectiveProperties,
  type OntologyItemSource,
  type ResolvedOntologyView,
} from "../domain/ontology-resolution.js";
import {
  parseOntologyRule,
  validateRuleAgainstView,
  type OntologyRule,
  type RuleSaveError,
  type RuleSeverity,
} from "../domain/ontology-rules.js";
import type {
  ClassCreateInput,
  ClassUpdateInput,
  ManagedClass,
  ManagedFamily,
  ManagedRelation,
  ManagedRule,
  ManagedSummary,
  ManagedVersion,
  ManagedVersionChainEntry,
  OntologyManagementRepository,
  OntologyManagementTransactions,
  PropertyInput,
  PublishImpact,
  RelationCreateInput,
  RelationUpdateInput,
} from "./ontology-management-ports.js";

/** One child item as returned by GET detail, with provenance/inheritance. */
export interface DetailClass extends ManagedClass {
  inherited: boolean;
  source: OntologyItemSource;
}
export interface DetailRelation extends ManagedRelation {
  inherited: boolean;
  source: OntologyItemSource;
}
export interface DetailRule extends ManagedRule {
  inherited: boolean;
  source: OntologyItemSource;
}

export interface OntologyDetail {
  version: ManagedVersion;
  family: ManagedFamily;
  parentFamily: ManagedFamily | null;
  versionChain: ManagedVersionChainEntry[];
  classes: DetailClass[];
  relations: DetailRelation[];
  rules: DetailRule[];
  /** Public-id labels for every source version referenced by the detail. */
  sourceLabels: Map<Id, { ontologyPublicId: string; familyPublicId: string | null }>;
}

export interface ValidateReport {
  valid: boolean;
  errors: RuleSaveError[];
  warnings: RuleSaveError[];
  impact: PublishImpact | null;
}

/** A missing child row id is a persistence invariant breach, never a silent 0. */
function requireRowId(map: Map<string, Id>, key: string): Id {
  const id = map.get(key);
  if (id === undefined) {
    throw new AppError("internal_error", 500, `ontology row id missing for '${key}'`);
  }
  return id;
}

/**
 * Versioned ontology management (task 2.1, design §6.1). Org-level resource:
 * reads see global platform/industry plus own-org customer families; writes are
 * caller-org customer drafts only. Logical keys are immutable; inherited items
 * are read-only except allowed tightening, which materializes a local override.
 */
export class OntologyManagementService {
  constructor(private readonly transactions: OntologyManagementTransactions) {}

  list(orgId: Id, filters: {
    layer?: OntologyLayer;
    parentFamilyPublicId?: string;
    includeArchived: boolean;
  }): Promise<ManagedSummary[]> {
    return this.transactions.run((repo) => repo.listVersions(orgId, filters));
  }

  async create(orgId: Id, actorId: Id, input: {
    name: string;
    description?: string;
    parentFamilyPublicId?: string;
    layer?: OntologyLayer;
  }): Promise<ManagedVersion> {
    if (input.layer !== undefined && input.layer !== "customer") {
      throw new AppError("permission_denied", 403, "only customer ontologies can be created");
    }
    return this.transactions.run(async (repo) => {
      let parentFamilyId: Id | null = null;
      if (input.parentFamilyPublicId !== undefined) {
        const parent = await repo.findFamily(orgId, input.parentFamilyPublicId);
        if (parent === undefined) {
          throw new AppError("not_found", 404, "parent ontology family not found");
        }
        parentFamilyId = parent.id;
      }
      return repo.createFamilyDraft({
        orgId,
        name: input.name,
        description: input.description ?? "",
        parentFamilyId,
        actorId,
      });
    });
  }

  async get(orgId: Id, publicId: string): Promise<OntologyDetail> {
    return this.transactions.run(async (repo) => {
      const version = await this.visible(repo, orgId, publicId);
      const family = await repo.familyById(version.familyId);
      if (family === undefined) {
        throw new AppError("not_found", 404, "ontology family not found");
      }
      const parentFamily =
        version.parentFamilyId === null ? null : (await repo.familyById(version.parentFamilyId)) ?? null;
      const versionChain = await repo.versionChain(version.familyId);
      const view = await repo.effectiveView(version.id);
      const rowIds = await repo.childRowIds(version.id);
      const sourceIds = new Set<Id>();
      for (const cls of view.classes) sourceIds.add(cls.source.ontologyVersionId);
      for (const relation of view.relations) sourceIds.add(relation.source.ontologyVersionId);
      for (const rule of view.rules) sourceIds.add(rule.source.ontologyVersionId);
      const sourceLabels = await repo.versionLabels([...sourceIds]);

      const classes: DetailClass[] = view.classes.map((cls) => ({
        id: requireRowId(rowIds.classes, cls.key),
        key: cls.key,
        name: cls.name,
        description: cls.description,
        parentId: cls.parentKey === null ? null : requireRowId(rowIds.classes, cls.parentKey),
        parentKey: cls.parentKey,
        deprecated: cls.deprecated,
        properties: effectiveProperties(view, cls.key).map((property) => ({
          id: requireRowId(rowIds.properties, `${cls.key}.${property.key}`),
          key: property.key,
          name: property.name,
          type: property.type,
          required: property.required,
          enumValues: property.enumValues,
          isIdentifier: property.isIdentifier,
        })),
        inherited: cls.source.ontologyVersionId !== version.id,
        source: cls.source,
      }));
      const relations: DetailRelation[] = view.relations.map((relation) => ({
        id: requireRowId(rowIds.relations, relation.key),
        key: relation.key,
        name: relation.name,
        subjectClassKey: relation.subjectClassKey,
        objectClassKey: relation.objectClassKey,
        matchWeight: relation.matchWeight,
        excludesMatching: relation.excludesMatching,
        inherited: relation.source.ontologyVersionId !== version.id,
        source: relation.source,
      }));
      const rules: DetailRule[] = view.rules.map((rule) => ({
        id: rule.id,
        severity: rule.severity,
        rule: rule.rule,
        inherited: rule.source.ontologyVersionId !== version.id,
        source: rule.source,
      }));
      return { version, family, parentFamily, versionChain, classes, relations, rules, sourceLabels };
    });
  }

  async clone(orgId: Id, actorId: Id, publicId: string): Promise<ManagedVersion> {
    return this.transactions.run(async (repo) => {
      const version = await this.visible(repo, orgId, publicId);
      this.assertCustomerWrite(version);
      return repo.cloneDraft(version, actorId);
    });
  }

  async patch(orgId: Id, publicId: string, patch: {
    name?: string;
    description?: string;
    parentFamilyPublicId?: string | null;
  }): Promise<ManagedVersion> {
    return this.transactions.run(async (repo) => {
      const version = await this.visible(repo, orgId, publicId);
      this.assertCustomerWrite(version);
      this.assertDraft(version);
      let parentFamilyId: Id | null | undefined;
      if (patch.parentFamilyPublicId !== undefined) {
        if (patch.parentFamilyPublicId === null) {
          parentFamilyId = null;
        } else {
          const parent = await repo.findFamily(orgId, patch.parentFamilyPublicId);
          if (parent === undefined) {
            throw new AppError("not_found", 404, "parent ontology family not found");
          }
          if (parent.id === version.familyId) {
            throw new AppError("ontology_conflict", 422, "ontology family cannot be its own parent");
          }
          // Fail closed on cycles: walk the candidate parent's declared ancestor
          // chain (latest version per family) and reject revisiting this family.
          const visited = new Set<Id>([version.familyId]);
          let cursor: Id | null = parent.id;
          while (cursor !== null) {
            if (visited.has(cursor)) {
              throw new AppError("ontology_conflict", 422, "ontology family chain contains a cycle");
            }
            visited.add(cursor);
            const ancestor = await repo.familyById(cursor);
            if (ancestor === undefined) {
              throw new AppError("not_found", 404, "parent ontology family not found");
            }
            cursor = ancestor.parentFamilyId;
          }
          parentFamilyId = parent.id;
        }
      }
      return repo.patchDraft(version.id, {
        ...(patch.name === undefined ? {} : { name: patch.name }),
        ...(patch.description === undefined ? {} : { description: patch.description }),
        ...(parentFamilyId === undefined ? {} : { parentFamilyId }),
      });
    });
  }

  async remove(orgId: Id, publicId: string): Promise<void> {
    return this.transactions.run(async (repo) => {
      const version = await this.visible(repo, orgId, publicId);
      this.assertCustomerWrite(version);
      this.assertDraft(version);
      await repo.deleteDraft(version);
    });
  }

  async validate(orgId: Id, publicId: string): Promise<ValidateReport> {
    return this.transactions.run(async (repo) => {
      const version = await this.visible(repo, orgId, publicId);
      const view = await repo.effectiveView(version.id);
      const { errors, warnings } = this.ruleIssues(view);
      const impact = await repo.publishImpact(version);
      return { valid: errors.length === 0, errors, warnings, impact };
    });
  }

  async impact(orgId: Id, publicId: string): Promise<PublishImpact> {
    return this.transactions.run(async (repo) => {
      const version = await this.visible(repo, orgId, publicId);
      return repo.publishImpact(version);
    });
  }

  async publish(orgId: Id, publicId: string): Promise<ManagedVersion> {
    return this.transactions.run(async (repo) => {
      const version = await this.visible(repo, orgId, publicId);
      this.assertCustomerWrite(version);
      this.assertDraft(version);
      const view = await repo.effectiveView(version.id);
      const { errors, warnings } = this.ruleIssues(view);
      if (errors.length > 0) {
        throw new AppError("ontology_validation_failed", 422, "ontology validation failed", {
          errors,
          warnings,
        });
      }
      const impact = await repo.publishImpact(version);
      if (impact.blocked) {
        throw new AppError("ontology_breaking_change", 409, "ontology publish blocked by breaking changes", {
          impact: {
            blocked: impact.blocked,
            blockers: impact.blockers,
            affected: impact.affected,
          },
        });
      }
      return repo.publishDraft(version);
    });
  }

  // ---- Child CRUD (draft-only; inherited items read-only except tightening) ----

  async createClass(orgId: Id, publicId: string, input: ClassCreateInput): Promise<ManagedClass> {
    return this.transactions.run(async (repo) => {
      const version = await this.writableDraft(repo, orgId, publicId);
      return repo.createClass(version.id, input);
    });
  }

  async updateClass(orgId: Id, publicId: string, classId: Id, input: ClassUpdateInput): Promise<ManagedClass> {
    return this.transactions.run(async (repo) => {
      const version = await this.writableDraft(repo, orgId, publicId);
      const row = await repo.classRow(classId);
      if (row === undefined) throw new AppError("not_found", 404, "ontology class not found");
      if (row.ontologyId === version.id) {
        return repo.updateClass(version.id, classId, input);
      }
      // Inherited class: only tightening creates a local override (same key).
      const view = await repo.effectiveView(version.id);
      const inherited = view.classes.find((cls) => cls.key === row.key);
      if (inherited === undefined) throw new AppError("not_found", 404, "ontology class not found");
      if (input.name !== undefined || input.description !== undefined || input.deprecated !== undefined) {
        throw new AppError("ontology_inherited_read_only", 409, "inherited class cannot be renamed, redescribed or deprecated");
      }
      const tightened = this.tightenProperties(view, row.key, input.properties);
      if (!tightened.changed) {
        throw new AppError("ontology_inherited_read_only", 409, "inherited class override requires a tightening or new property");
      }
      return repo.createClass(version.id, {
        name: inherited.name,
        description: inherited.description,
        parentKey: inherited.parentKey,
        deprecated: inherited.deprecated,
        properties: tightened.properties,
      });
    });
  }

  async deleteClass(orgId: Id, publicId: string, classId: Id): Promise<void> {
    return this.transactions.run(async (repo) => {
      const version = await this.writableDraft(repo, orgId, publicId);
      const row = await repo.classRow(classId);
      if (row === undefined) throw new AppError("not_found", 404, "ontology class not found");
      if (row.ontologyId !== version.id) {
        throw new AppError("ontology_inherited_read_only", 409, "inherited class cannot be deleted");
      }
      await repo.deleteClass(version.id, classId);
    });
  }

  async createRelation(orgId: Id, publicId: string, input: RelationCreateInput): Promise<ManagedRelation> {
    return this.transactions.run(async (repo) => {
      const version = await this.writableDraft(repo, orgId, publicId);
      return repo.createRelation(version.id, input);
    });
  }

  async updateRelation(orgId: Id, publicId: string, relationId: Id, input: RelationUpdateInput): Promise<ManagedRelation> {
    return this.transactions.run(async (repo) => {
      const version = await this.writableDraft(repo, orgId, publicId);
      const row = await repo.relationRow(relationId);
      if (row === undefined) throw new AppError("not_found", 404, "ontology relation not found");
      if (row.ontologyId === version.id) {
        return repo.updateRelation(version.id, relationId, input);
      }
      // Inherited relation: no type/endpoint change; a local override may only
      // adjust match weight / excludes_matching, so reject any rename.
      if (input.name !== undefined) {
        throw new AppError("ontology_inherited_read_only", 409, "inherited relation cannot be renamed");
      }
      const view = await repo.effectiveView(version.id);
      const inherited = view.relations.find((relation) => relation.key === row.key);
      if (inherited === undefined) throw new AppError("not_found", 404, "ontology relation not found");
      return repo.createRelation(version.id, {
        name: inherited.name,
        subjectClassKey: inherited.subjectClassKey,
        objectClassKey: inherited.objectClassKey,
        matchWeight: input.matchWeight ?? inherited.matchWeight,
        excludesMatching: input.excludesMatching ?? inherited.excludesMatching,
      });
    });
  }

  async deleteRelation(orgId: Id, publicId: string, relationId: Id): Promise<void> {
    return this.transactions.run(async (repo) => {
      const version = await this.writableDraft(repo, orgId, publicId);
      const row = await repo.relationRow(relationId);
      if (row === undefined) throw new AppError("not_found", 404, "ontology relation not found");
      if (row.ontologyId !== version.id) {
        throw new AppError("ontology_inherited_read_only", 409, "inherited relation cannot be deleted");
      }
      await repo.deleteRelation(version.id, relationId);
    });
  }

  async createRule(orgId: Id, publicId: string, severity: RuleSeverity, raw: unknown): Promise<ManagedRule> {
    return this.transactions.run(async (repo) => {
      const version = await this.writableDraft(repo, orgId, publicId);
      const rule = this.parseRule(raw);
      await this.assertRuleRefs(repo, version.id, rule);
      return repo.createRule(version.id, severity, rule);
    });
  }

  async updateRule(orgId: Id, publicId: string, ruleId: Id, patch: { severity?: RuleSeverity; rule?: unknown }): Promise<ManagedRule> {
    return this.transactions.run(async (repo) => {
      const version = await this.writableDraft(repo, orgId, publicId);
      const row = await repo.ruleRow(ruleId);
      if (row === undefined) throw new AppError("not_found", 404, "ontology rule not found");
      if (row.ontologyId !== version.id) {
        throw new AppError("ontology_inherited_read_only", 409, "inherited rule cannot be edited");
      }
      const rule = patch.rule === undefined ? row.rule : this.parseRule(patch.rule);
      if (patch.rule !== undefined) await this.assertRuleRefs(repo, version.id, rule);
      return repo.updateRule(version.id, ruleId, {
        ...(patch.severity === undefined ? {} : { severity: patch.severity }),
        ...(patch.rule === undefined ? {} : { rule }),
      });
    });
  }

  async deleteRule(orgId: Id, publicId: string, ruleId: Id): Promise<void> {
    return this.transactions.run(async (repo) => {
      const version = await this.writableDraft(repo, orgId, publicId);
      const row = await repo.ruleRow(ruleId);
      if (row === undefined) throw new AppError("not_found", 404, "ontology rule not found");
      if (row.ontologyId !== version.id) {
        throw new AppError("ontology_inherited_read_only", 409, "inherited rule cannot be deleted");
      }
      await repo.deleteRule(version.id, ruleId);
    });
  }

  // ---- Helpers ----

  private async visible(repo: OntologyManagementRepository, orgId: Id, publicId: string): Promise<ManagedVersion> {
    const version = await repo.findVersion(orgId, publicId);
    if (version === undefined) throw new AppError("not_found", 404, "ontology not found");
    return version;
  }

  private async writableDraft(repo: OntologyManagementRepository, orgId: Id, publicId: string): Promise<ManagedVersion> {
    const version = await this.visible(repo, orgId, publicId);
    this.assertCustomerWrite(version);
    this.assertDraft(version);
    return version;
  }

  private assertCustomerWrite(version: ManagedVersion): void {
    if (version.layer !== "customer") {
      throw new AppError("permission_denied", 403, "platform and industry ontologies are read-only");
    }
  }

  private assertDraft(version: ManagedVersion): void {
    if (version.status !== "draft") {
      throw new AppError("ontology_not_draft", 409, "only draft ontologies can be modified");
    }
  }

  private parseRule(raw: unknown): OntologyRule {
    return parseOntologyRule(raw);
  }

  private async assertRuleRefs(repo: OntologyManagementRepository, versionId: Id, rule: OntologyRule): Promise<void> {
    const view = await repo.effectiveView(versionId);
    const errors = validateRuleAgainstView(rule, view);
    if (errors.length > 0) {
      throw new AppError("ontology_rule_invalid", 422, "ontology rule invalid", { errors });
    }
  }

  /** Aggregated save-time rule issues over the effective view's rules. */
  private ruleIssues(view: ResolvedOntologyView): { errors: RuleSaveError[]; warnings: RuleSaveError[] } {
    const errors: RuleSaveError[] = [];
    const warnings: RuleSaveError[] = [];
    for (const resolved of view.rules) {
      const issues = validateRuleAgainstView(resolved.rule, view);
      for (const issue of issues) {
        errors.push({ ...issue, path: `rules.${resolved.id}.${issue.path}` });
      }
      if (resolved.severity === "warning") {
        warnings.push({
          code: "warning_rule",
          message: `rule ${resolved.id} (${resolved.rule.kind}) is advisory`,
          path: `rules.${resolved.id}`,
        });
      }
    }
    return { errors, warnings };
  }

  /**
   * Inherited property tightening: required false->true, enum subset and new
   * local properties only. `changed` reports whether anything actually
   * tightens/adds, so a no-op PATCH never materializes an override row.
   */
  private tightenProperties(
    view: ResolvedOntologyView,
    classKey: string,
    properties: PropertyInput[] | undefined,
  ): { properties: PropertyInput[]; changed: boolean } {
    const inherited = effectiveProperties(view, classKey);
    if (properties === undefined) {
      return {
        properties: inherited.map((property) => ({
          name: property.name,
          key: property.key,
          type: property.type,
          required: property.required,
          enumValues: property.enumValues,
          isIdentifier: property.isIdentifier,
        })),
        changed: false,
      };
    }
    const inheritedByKey = new Map(inherited.map((property) => [property.key, property]));
    let changed = false;
    const next = properties.map((property) => {
      const key = property.key ?? property.name.toLowerCase();
      const before = inheritedByKey.get(key);
      if (before === undefined) {
        changed = true; // new local property: allowed
        return property;
      }
      if (property.type !== before.type) {
        throw new AppError("ontology_conflict", 422, `inherited property '${key}' type cannot change`);
      }
      if (property.name !== before.name) {
        throw new AppError("ontology_inherited_read_only", 409, `inherited property '${key}' cannot be renamed`);
      }
      if ((property.isIdentifier ?? false) !== before.isIdentifier) {
        throw new AppError("ontology_inherited_read_only", 409, `inherited property '${key}' identifier flag is read-only`);
      }
      if (before.required && !property.required) {
        throw new AppError("ontology_conflict", 422, `inherited property '${key}' cannot relax required`);
      }
      if (!before.required && property.required) changed = true;
      const nextEnum = property.enumValues ?? null;
      if (before.enumValues !== null) {
        if (nextEnum === null || !nextEnum.every((value) => before.enumValues!.some((candidate) => JSON.stringify(candidate) === JSON.stringify(value)))) {
          throw new AppError("ontology_conflict", 422, `inherited property '${key}' enum must be a subset`);
        }
        // Subset with equal length is the same set: not a tightening.
        if (nextEnum.length !== before.enumValues.length) changed = true;
      } else if (nextEnum !== null) {
        changed = true; // adding an enum restriction tightens
      }
      return { ...property, key };
    });
    return { properties: next, changed };
  }
}