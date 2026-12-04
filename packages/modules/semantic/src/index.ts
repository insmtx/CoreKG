export type { KnowledgeStatus, Visibility } from "./domain/status.js";
export { normalizeEntityName } from "./domain/entity.js";
export type { Entity } from "./domain/entity.js";
export type { Relation } from "./domain/relation.js";
export type { Fact, FactValue } from "./domain/fact.js";
export type { KnowledgeEvent } from "./domain/event.js";
export type {
  Ontology,
  OntologyClass,
  OntologyLayer,
  OntologyProperty,
  OntologyPropertyType,
  OntologyRelation,
} from "./domain/ontology.js";
export { intervalsOverlap, isValidAt } from "./domain/validity.js";
