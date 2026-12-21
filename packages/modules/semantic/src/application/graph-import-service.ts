import type {
  GraphImportBulkResponse,
  GraphImportItem,
  GraphImportPreviewItem,
  GraphImportPreviewResponse,
} from "@corekg/contracts";
import { AppError, type ImportModelGateway } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { Entity } from "../domain/entity.js";
import {
  canonicalTripleKey,
  graphImportPrompt,
  parseGraphExtraction,
  validateGraphImportItem,
  type GraphImportResolved,
} from "../domain/graph-import.js";
import type { OntologyClass, OntologyRelation } from "../domain/ontology.js";
import type { GraphScope, GraphTransactions } from "./graph-ports.js";
import { requireGraph } from "./graph-service.js";

export interface GraphImportServiceDeps {
  transactions: GraphTransactions;
  gateway: ImportModelGateway;
  now?: () => Date;
}

interface GraphImportCatalog {
  namespaceId: Id;
  classes: OntologyClass[];
  relations: OntologyRelation[];
}

interface EvaluatedItem {
  item: GraphImportItem;
  status: "ready" | "duplicate" | "invalid";
  reason: string | undefined;
  resolved: GraphImportResolved | undefined;
}

export class GraphImportService {
  private readonly now: () => Date;

  constructor(private readonly deps: GraphImportServiceDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  async preview(input: {
    orgId: Id;
    graphPublicId: string;
    text: string;
  }): Promise<GraphImportPreviewResponse> {
    const catalog = await this.deps.transactions.run(async ({ graphs, ontologies }) => {
      const graph = await requireGraph(graphs, input.orgId, input.graphPublicId);
      const [classes, relations] = await Promise.all([
        ontologies.listClasses(graph.ontologyId),
        ontologies.listRelations(graph.ontologyId),
      ]);
      return { namespaceId: graph.namespaceId, classes, relations } satisfies GraphImportCatalog;
    });
    const result = await this.deps.gateway.chat({
      orgId: input.orgId,
      scene: "qa",
      messages: [
        { role: "system", content: graphImportPrompt(catalog.classes, catalog.relations) },
        { role: "user", content: input.text },
      ],
      temperature: 0,
      maxTokens: 4000,
    });
    const drafts = parseGraphExtraction(result.content);
    if (drafts.length === 0) {
      throw new AppError("invalid_argument", 400, "graph_import_empty");
    }
    const evaluated = await this.deps.transactions.run((scope) =>
      this.evaluate(scope, catalog, drafts),
    );
    const items: GraphImportPreviewItem[] = evaluated.map((entry) =>
      entry.reason === undefined
        ? { ...entry.item, status: entry.status }
        : { ...entry.item, status: entry.status, reason: entry.reason },
    );
    return { items, total: items.length };
  }

  bulkCreate(input: {
    orgId: Id;
    graphPublicId: string;
    actorId: Id;
    items: GraphImportItem[];
  }): Promise<GraphImportBulkResponse> {
    return this.deps.transactions.run(async (scope) => {
      const graph = await requireGraph(scope.graphs, input.orgId, input.graphPublicId);
      const [classes, relations] = await Promise.all([
        scope.ontologies.listClasses(graph.ontologyId),
        scope.ontologies.listRelations(graph.ontologyId),
      ]);
      const catalog: GraphImportCatalog = {
        namespaceId: graph.namespaceId,
        classes,
        relations,
      };
      const evaluated = await this.evaluate(scope, catalog, input.items);
      for (const entry of evaluated) {
        if (entry.status === "invalid") {
          throw new AppError(
            "invalid_argument",
            400,
            entry.reason ?? "graph_import_field_invalid",
          );
        }
        if (entry.status === "duplicate") {
          throw new AppError("conflict", 409, entry.reason ?? "graph_relation_exists");
        }
      }

      const entityCache = new Map<string, Entity>();
      const findOrCreateEntity = async (
        classId: Id,
        canonicalName: string,
        normalizedName: string,
      ): Promise<{ entity: Entity; created: boolean }> => {
        const key = `${classId}\0${normalizedName}`;
        const cached = entityCache.get(key);
        if (cached !== undefined) {
          return { entity: cached, created: false };
        }
        const existing = await scope.entities.findByNaturalKey({
          namespaceId: graph.namespaceId,
          classId,
          normalizedName,
        });
        if (existing !== undefined) {
          entityCache.set(key, existing);
          return { entity: existing, created: false };
        }
        const inserted = await scope.entities.insert({
          orgId: graph.orgId,
          namespaceId: graph.namespaceId,
          classId,
          canonicalName,
          normalizedName,
          properties: {},
          visibility: "space",
          confidence: null,
          createdBy: input.actorId,
          status: "published",
        });
        entityCache.set(key, inserted);
        return { entity: inserted, created: true };
      };

      const nodeIds = new Set<string>();
      for (const entry of evaluated) {
        const resolved = entry.resolved;
        if (resolved === undefined) {
          continue;
        }
        const subject = await findOrCreateEntity(
          resolved.subjectClassId,
          resolved.item.subject,
          resolved.subjectNormalized,
        );
        const object = await findOrCreateEntity(
          resolved.objectClassId,
          resolved.item.object,
          resolved.objectNormalized,
        );
        if (subject.created) {
          nodeIds.add(subject.entity.publicId);
        }
        if (object.created) {
          nodeIds.add(object.entity.publicId);
        }
        await scope.relations.insert({
          orgId: graph.orgId,
          namespaceId: graph.namespaceId,
          subjectId: subject.entity.id,
          relationTypeId: resolved.relationTypeId,
          objectId: object.entity.id,
          properties: {},
          validFrom: this.now(),
          validTo: null,
          visibility: "space",
          confidence: null,
          createdBy: input.actorId,
          status: "published",
        });
      }
      return { created: input.items.length, node_ids: [...nodeIds] };
    });
  }

  private async evaluate(
    scope: GraphScope,
    catalog: GraphImportCatalog,
    items: GraphImportItem[],
  ): Promise<EvaluatedItem[]> {
    const seen = new Set<string>();
    const evaluated: EvaluatedItem[] = [];
    for (const draft of items) {
      const basic = validateGraphImportItem(draft, catalog.classes, catalog.relations);
      if (!basic.ok) {
        evaluated.push({
          item: basic.item,
          status: "invalid",
          reason: basic.reason,
          resolved: undefined,
        });
        continue;
      }
      const resolved = basic.resolved;
      const key = canonicalTripleKey(resolved);
      const batchDuplicate = seen.has(key);
      seen.add(key);
      let duplicate = batchDuplicate;
      if (!duplicate) {
        const [subject, object] = await Promise.all([
          scope.entities.findByNaturalKey({
            namespaceId: catalog.namespaceId,
            classId: resolved.subjectClassId,
            normalizedName: resolved.subjectNormalized,
          }),
          scope.entities.findByNaturalKey({
            namespaceId: catalog.namespaceId,
            classId: resolved.objectClassId,
            normalizedName: resolved.objectNormalized,
          }),
        ]);
        if (subject !== undefined && object !== undefined) {
          duplicate = await scope.relations.existsTriple({
            namespaceId: catalog.namespaceId,
            relationTypeId: resolved.relationTypeId,
            subjectId: subject.id,
            objectId: object.id,
          });
        }
      }
      if (duplicate) {
        evaluated.push({
          item: resolved.item,
          status: "duplicate",
          reason: "graph_relation_exists",
          resolved,
        });
      } else {
        evaluated.push({
          item: resolved.item,
          status: "ready",
          reason: undefined,
          resolved,
        });
      }
    }
    return evaluated;
  }
}
