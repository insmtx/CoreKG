import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { KnowledgeGraph } from "../domain/graph.js";
import type { OntologyClass, OntologyProperty, OntologyRelation } from "../domain/ontology.js";
import type { GraphTemplate, GraphTransactions } from "./graph-ports.js";
import { applyTemplate, requireGraph } from "./graph-service.js";
import type { OntologyPropertyInput, OntologyRepository } from "./ports.js";

export interface GraphTagView {
  tag: OntologyClass;
  properties: OntologyProperty[];
}

export interface GraphOntologyView {
  version: number;
  tags: GraphTagView[];
  edges: OntologyRelation[];
}

/**
 * Tag/edge edits for one graph. Every write bumps the ontology version and
 * appends a local_change EOV in the same transaction; the graph's version is
 * display-only and never a data snapshot.
 */
export class GraphOntologyService {
  constructor(private readonly transactions: GraphTransactions) {}

  view(orgId: Id, graphPublicId: string): Promise<GraphOntologyView> {
    return this.transactions.run(async ({ graphs, ontologies }) => {
      const graph = await requireGraph(graphs, orgId, graphPublicId);
      return this.read(ontologies, graph);
    });
  }

  createTag(input: {
    orgId: Id;
    graphPublicId: string;
    name: string;
    description: string;
    properties: OntologyPropertyInput[];
    actorId: Id;
  }): Promise<GraphTagView> {
    return this.transactions.run(async ({ graphs, ontologies, binding }) => {
      const graph = await requireGraph(graphs, input.orgId, input.graphPublicId);
      await binding.lockGraph(graph.id);
      const cls = await ontologies.createClass({
        ontologyId: graph.ontologyId,
        name: requireName(input.name, "tag name"),
        description: input.description,
        properties: input.properties,
      });
      await ontologies.bumpVersion(graph.ontologyId);
      await binding.rebind(graph, "local_change", input.actorId);
      return {
        tag: cls,
        properties: await propertiesOf(ontologies, graph.ontologyId, cls.id),
      };
    });
  }

  updateTag(input: {
    orgId: Id;
    graphPublicId: string;
    tagId: Id;
    name: string | undefined;
    description: string | undefined;
    properties: OntologyPropertyInput[] | undefined;
    actorId: Id;
  }): Promise<GraphTagView> {
    return this.transactions.run(async ({ graphs, ontologies, binding }) => {
      const graph = await requireGraph(graphs, input.orgId, input.graphPublicId);
      await binding.lockGraph(graph.id);
      const updated = await ontologies.updateClass({
        ontologyId: graph.ontologyId,
        classId: input.tagId,
        name: input.name === undefined ? undefined : requireName(input.name, "tag name"),
        description: input.description,
        properties: input.properties,
      });
      if (updated === undefined) {
        throw new AppError("not_found", 404, "tag not found");
      }
      await ontologies.bumpVersion(graph.ontologyId);
      await binding.rebind(graph, "local_change", input.actorId);
      return {
        tag: updated,
        properties: await propertiesOf(ontologies, graph.ontologyId, updated.id),
      };
    });
  }

  deleteTag(input: { orgId: Id; graphPublicId: string; tagId: Id; actorId: Id }): Promise<void> {
    return this.transactions.run(async ({ graphs, ontologies, binding }) => {
      const graph = await requireGraph(graphs, input.orgId, input.graphPublicId);
      await binding.lockGraph(graph.id);
      if (await ontologies.classInUse(input.tagId)) {
        throw new AppError("conflict", 409, "tag is used by entities");
      }
      if (!(await ontologies.deleteClass(graph.ontologyId, input.tagId))) {
        throw new AppError("not_found", 404, "tag not found");
      }
      await ontologies.bumpVersion(graph.ontologyId);
      await binding.rebind(graph, "local_change", input.actorId);
    });
  }

  createEdge(input: {
    orgId: Id;
    graphPublicId: string;
    name: string;
    subjectTagId: Id | null;
    objectTagId: Id | null;
    actorId: Id;
  }): Promise<OntologyRelation> {
    return this.transactions.run(async ({ graphs, ontologies, binding }) => {
      const graph = await requireGraph(graphs, input.orgId, input.graphPublicId);
      await binding.lockGraph(graph.id);
      await requireClasses(ontologies, graph.ontologyId, [
        input.subjectTagId,
        input.objectTagId,
      ]);
      const relation = await ontologies.createRelation({
        ontologyId: graph.ontologyId,
        name: requireName(input.name, "edge name"),
        subjectClassId: input.subjectTagId,
        objectClassId: input.objectTagId,
      });
      await ontologies.bumpVersion(graph.ontologyId);
      await binding.rebind(graph, "local_change", input.actorId);
      return relation;
    });
  }

  updateEdge(input: {
    orgId: Id;
    graphPublicId: string;
    edgeId: Id;
    subjectTagId: Id | null;
    objectTagId: Id | null;
    actorId: Id;
  }): Promise<OntologyRelation> {
    return this.transactions.run(async ({ graphs, ontologies, binding }) => {
      const graph = await requireGraph(graphs, input.orgId, input.graphPublicId);
      await binding.lockGraph(graph.id);
      await requireClasses(ontologies, graph.ontologyId, [
        input.subjectTagId,
        input.objectTagId,
      ]);
      const updated = await ontologies.updateRelation({
        ontologyId: graph.ontologyId,
        relationId: input.edgeId,
        subjectClassId: input.subjectTagId,
        objectClassId: input.objectTagId,
      });
      if (updated === undefined) {
        throw new AppError("not_found", 404, "edge not found");
      }
      await ontologies.bumpVersion(graph.ontologyId);
      await binding.rebind(graph, "local_change", input.actorId);
      return updated;
    });
  }

  deleteEdge(input: { orgId: Id; graphPublicId: string; edgeId: Id; actorId: Id }): Promise<void> {
    return this.transactions.run(async ({ graphs, ontologies, binding }) => {
      const graph = await requireGraph(graphs, input.orgId, input.graphPublicId);
      await binding.lockGraph(graph.id);
      if (await ontologies.relationInUse(input.edgeId)) {
        throw new AppError("conflict", 409, "edge is used by relations");
      }
      if (!(await ontologies.deleteRelation(graph.ontologyId, input.edgeId))) {
        throw new AppError("not_found", 404, "edge not found");
      }
      await ontologies.bumpVersion(graph.ontologyId);
      await binding.rebind(graph, "local_change", input.actorId);
    });
  }

  applyTemplates(input: {
    orgId: Id;
    graphPublicId: string;
    template: GraphTemplate;
    actorId: Id;
  }): Promise<void> {
    return this.transactions.run(async ({ graphs, ontologies, binding }) => {
      const graph = await requireGraph(graphs, input.orgId, input.graphPublicId);
      await binding.lockGraph(graph.id);
      await applyTemplate(ontologies, graph.ontologyId, input.template);
      await ontologies.bumpVersion(graph.ontologyId);
      await binding.rebind(graph, "local_change", input.actorId);
    });
  }

  private async read(
    ontologies: OntologyRepository,
    graph: KnowledgeGraph,
  ): Promise<GraphOntologyView> {
    const [classes, properties, edges] = await Promise.all([
      ontologies.listClasses(graph.ontologyId),
      ontologies.listProperties(graph.ontologyId),
      ontologies.listRelations(graph.ontologyId),
    ]);
    return {
      version: graph.ontologyVersion,
      tags: classes.map((tag) => ({
        tag,
        properties: properties.filter((property) => property.classId === tag.id),
      })),
      edges,
    };
  }
}

async function propertiesOf(
  ontologies: OntologyRepository,
  ontologyId: Id,
  classId: Id,
): Promise<OntologyProperty[]> {
  const properties = await ontologies.listProperties(ontologyId);
  return properties.filter((property) => property.classId === classId);
}

async function requireClasses(
  ontologies: OntologyRepository,
  ontologyId: Id,
  classIds: Array<Id | null>,
): Promise<void> {
  const known = new Set((await ontologies.listClasses(ontologyId)).map((item) => item.id));
  for (const classId of classIds) {
    if (classId !== null && !known.has(classId)) {
      throw new AppError("invalid_argument", 400, "unknown tag");
    }
  }
}

function requireName(value: string, field: string): string {
  const name = value.trim();
  if (name === "" || name.length > 64) {
    throw new AppError("invalid_argument", 400, `${field} must be 1..64 chars`);
  }
  return name;
}
