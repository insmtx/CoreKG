import { describe, expect, it } from "vitest";
import type { EntityRepository, OntologyPort } from "../src/application/ports.js";
import { EntityService } from "../src/application/entity-service.js";
import { normalizeEntityName, type Entity } from "../src/domain/entity.js";
import { fakeAuthority } from "./support/acl.js";
import { fakeAliasMethods, fakeEntityTransactions, fakeEntityWriteMethods } from "./support/entity-repo.js";

const ontology: OntologyPort = {
  resolveClass: async (_ns, ref) =>
    ref.name === "Person" || ref.classId === 10
      ? { classId: 10, classKey: "person", eovId: 100 }
      : undefined,
  resolveRelationType: async () => undefined,
  validateEntity: async () => ({ ok: true, errors: [] }),
  validateRelation: async () => ({ ok: true, errors: [] }),
  validateFact: async () => ({ ok: true, errors: [] }),
  resolveFactProperty: async () => ({ propertyId: 7, propertyKey: "age", eovId: 100 }),
  boundEovId: async () => 100,
  effectiveView: async () => undefined,
};

function inMemoryRepo(seed: Entity[] = []): { repo: EntityRepository; entities: Entity[] } {
  const entities = [...seed];
  let nextId = 100;
  const repo: EntityRepository = {
    async findByNaturalKey({ namespaceId, classId, normalizedName }) {
      return entities.find(
        (entity) =>
          entity.namespaceId === namespaceId &&
          entity.classId === classId &&
          entity.normalizedName === normalizedName &&
          entity.mergedInto === null,
      );
    },
    async findById(id) {
      return entities.find((entity) => entity.id === id);
    },
    async findByPublicId(orgId, publicId) {
      return entities.find((entity) => entity.orgId === orgId && entity.publicId === publicId);
    },
    async insert(input) {
      const existing = await this.findByNaturalKey(input);
      if (existing !== undefined) return existing;
      nextId += 1;
      const entity: Entity = {
        id: nextId,
        publicId: `ent${nextId}`,
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        classId: input.classId,
        classKey: input.classKey,
        className: "Person",
        canonicalName: input.canonicalName,
        normalizedName: input.normalizedName,
        properties: input.properties,
        visibility: input.visibility,
        mergedInto: null,
        mergedIntoPublicId: null,
        version: 1,
        status: input.status,
        confidence: input.confidence,
      };
      entities.push(entity);
      return entity;
    },
    async update(input) {
      const index = entities.findIndex((entity) => entity.id === input.id);
      if (index === -1) return undefined;
      const next: Entity = {
        ...entities[index]!,
        canonicalName: input.canonicalName,
        normalizedName: input.normalizedName,
        properties: input.properties,
        version: entities[index]!.version + 1,
      };
      entities[index] = next;
      return next;
    },
    async list() {
      return { items: entities, nextCursor: null };
    },
    ...fakeAliasMethods(),
    ...fakeEntityWriteMethods(),
  };
  return { repo, entities };
}

const input = {
  orgId: 1,
  namespaceId: 2,
  class: "Person",
  name: "Alice",
  createdBy: 9,
};

describe("EntityService.create", () => {
  it("normalizes variants onto one entity", async () => {
    const { repo, entities } = inMemoryRepo();
    const service = new EntityService(repo, ontology, fakeAuthority(), fakeEntityTransactions(repo));

    const first = await service.create(input);
    const second = await service.create({ ...input, name: "  ＡLICE " });

    expect(second.publicId).toBe(first.publicId);
    expect(entities).toHaveLength(1);
    expect(first.status).toBe("proposed");
  });

  it("rejects an unknown class", async () => {
    const { repo } = inMemoryRepo();
    await expect(
      new EntityService(repo, ontology, fakeAuthority(), fakeEntityTransactions(repo)).create({ ...input, class: "Ghost" }),
    ).rejects.toMatchObject({ code: "invalid_argument", status: 400 });
  });
});

describe("EntityService.resolve", () => {
  const chain = (hops: number, cycle = false): Entity[] => {
    const list: Entity[] = [];
    for (let index = 0; index < hops + 1; index += 1) {
      list.push({
        id: index + 1,
        publicId: `ent${index + 1}`,
        orgId: 1,
        namespaceId: 2,
        classId: 10,
        classKey: "person",
        className: "Person",
        canonicalName: `e${index}`,
        normalizedName: `e${index}`,
        properties: {},
        visibility: "space",
        mergedInto: index < hops ? index + 2 : cycle ? 1 : null,
        mergedIntoPublicId: null,
        version: 1,
        status: "published",
        confidence: null,
      });
    }
    return list;
  };

  it("follows a merge chain up to five hops", async () => {
    const { repo } = inMemoryRepo(chain(5));
    await expect(new EntityService(repo, ontology, fakeAuthority(), fakeEntityTransactions(repo)).resolve(1)).resolves.toBe(6);
  });

  it("rejects a chain longer than five hops", async () => {
    const { repo } = inMemoryRepo(chain(6));
    await expect(new EntityService(repo, ontology, fakeAuthority(), fakeEntityTransactions(repo)).resolve(1)).rejects.toMatchObject({
      code: "conflict",
      status: 409,
    });
  });

  it("rejects a merge cycle", async () => {
    const { repo } = inMemoryRepo([
      { ...chain(1)[0]!, mergedInto: 2 },
      { ...chain(1)[0]!, id: 2, mergedInto: 1 },
    ]);
    await expect(new EntityService(repo, ontology, fakeAuthority(), fakeEntityTransactions(repo)).resolve(1)).rejects.toMatchObject({
      code: "conflict",
      status: 409,
    });
  });
});

describe("EntityService.update", () => {
  const seed = (): Entity[] => [
    {
      id: 1,
      publicId: "ent1",
      orgId: 1,
      namespaceId: 2,
      classId: 10,
      classKey: "person",
      className: "Person",
      canonicalName: "Alice",
      normalizedName: normalizeEntityName("Alice"),
      properties: { role: "dev" },
      visibility: "space",
      mergedInto: null,
      mergedIntoPublicId: null,
      version: 2,
      status: "published",
      confidence: null,
    },
    {
      id: 2,
      publicId: "ent2",
      orgId: 1,
      namespaceId: 2,
      classId: 10,
      classKey: "person",
      className: "Person",
      canonicalName: "Bob",
      normalizedName: normalizeEntityName("Bob"),
      properties: {},
      visibility: "space",
      mergedInto: null,
      mergedIntoPublicId: null,
      version: 1,
      status: "published",
      confidence: null,
    },
  ];

  it("renames and replaces properties in place with version increment", async () => {
    const { repo, entities } = inMemoryRepo(seed());
    const service = new EntityService(repo, ontology, fakeAuthority(), fakeEntityTransactions(repo));
    const updated = await service.update({
      orgId: 1,
      namespaceId: 2,
      publicId: "ent1",
      name: " Alice Chen ",
      properties: { role: "lead" },
    });
    expect(updated.canonicalName).toBe("Alice Chen");
    expect(updated.normalizedName).toBe(normalizeEntityName("Alice Chen"));
    expect(updated.properties).toEqual({ role: "lead" });
    expect(updated.version).toBe(3);
    expect(entities[0]?.status).toBe("published");
  });

  it("rejects renaming onto another entity's normalized name", async () => {
    const { repo } = inMemoryRepo(seed());
    const service = new EntityService(repo, ontology, fakeAuthority(), fakeEntityTransactions(repo));
    await expect(
      service.update({ orgId: 1, namespaceId: 2, publicId: "ent1", name: " bob " }),
    ).rejects.toMatchObject({ code: "conflict", status: 409 });
  });

  it("rejects an entity from another space", async () => {
    const { repo } = inMemoryRepo(seed());
    const service = new EntityService(repo, ontology, fakeAuthority(), fakeEntityTransactions(repo));
    await expect(
      service.update({ orgId: 1, namespaceId: 99, publicId: "ent1", name: "Alice" }),
    ).rejects.toMatchObject({ code: "not_found", status: 404 });
  });
});
