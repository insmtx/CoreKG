import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { multipart } from "./support/client.mjs";
import { createContext, uniqueName } from "./support/context.mjs";

let ctx;

before(async () => {
  ctx = await createContext({ prefix: "SmartImport" });
});

after(() => {
  assert.ok(ctx !== undefined, "context was created");
});

async function freshNamespace(label) {
  const created = await ctx.createNamespace(uniqueName(label));
  return created.id;
}

/**
 * Preview calls a real model when run locally; assert the contract and accept
 * an empty-extraction 400 because model output can vary.
 */
function assertPreview(response, emptyCodes, checkItem) {
  if (response.status === 400) {
    assert.equal(response.body.code, "invalid_argument");
    assert.ok(
      emptyCodes.includes(response.body.message),
      `unexpected preview error: ${JSON.stringify(response.body)}`,
    );
    return null;
  }
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.ok(Array.isArray(response.body.items));
  assert.equal(response.body.total, response.body.items.length);
  assert.ok(response.body.items.length >= 1);
  for (const item of response.body.items) {
    checkItem(item);
    assert.ok(["ready", "duplicate", "invalid"].includes(item.status));
    if (item.status === "invalid") {
      assert.equal(typeof item.reason, "string");
      assert.ok(item.reason.length > 0);
    }
  }
  return response.body;
}

test("tag smart import preview and bulk create", async () => {
  const previewNs = await freshNamespace("TagPreview");
  const preview = await ctx.client.request("/v3/tags/import/preview", {
    method: "POST",
    body: { namespace_id: previewNs, text: "Category:TagAlpha\nCategory:TagBeta" },
  });
  assertPreview(preview, ["tag_import_empty"], (item) => {
    assert.equal(typeof item.group, "string");
    assert.equal(typeof item.name, "string");
  });

  const emptyNs = await freshNamespace("TagEmpty");
  const empty = await ctx.client.request("/v3/tags/import/preview", {
    method: "POST",
    body: { namespace_id: emptyNs, text: "none" },
  });
  assertPreview(empty, ["tag_import_empty"], (item) => {
    assert.equal(typeof item.group, "string");
    assert.equal(typeof item.name, "string");
  });

  const bulkNs = await freshNamespace("TagBulk");
  const created = await ctx.client.request("/v3/tags/bulk", {
    method: "POST",
    body: {
      namespace_id: bulkNs,
      items: [
        { group: "Category", name: "TagAlpha" },
        { group: "Category", name: "TagBeta" },
      ],
    },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.created, 2);
});

test("qa smart import preview, bulk, enabled toggle and csv import", async () => {
  const previewNs = await freshNamespace("QaPreview");
  const preview = await ctx.client.request("/v3/qa-pairs/import/preview", {
    method: "POST",
    body: { namespace_id: previewNs, text: "What is Alpha?: Alpha answer\nWhat is Beta?: Beta answer" },
  });
  assertPreview(preview, ["qa_import_empty"], (item) => {
    assert.equal(typeof item.question, "string");
    assert.equal(typeof item.answer, "string");
  });

  const emptyNs = await freshNamespace("QaEmpty");
  const empty = await ctx.client.request("/v3/qa-pairs/import/preview", {
    method: "POST",
    body: { namespace_id: emptyNs, text: "none" },
  });
  assertPreview(empty, ["qa_import_empty"], (item) => {
    assert.equal(typeof item.question, "string");
    assert.equal(typeof item.answer, "string");
  });

  const bulkNs = await freshNamespace("QaBulk");
  const bulk = await ctx.client.request("/v3/qa-pairs/bulk", {
    method: "POST",
    body: {
      namespace_id: bulkNs,
      items: [
        { question: "What is Alpha?", answer: "Alpha answer" },
        { question: "What is Beta?", answer: "Beta answer" },
      ],
    },
  });
  assert.equal(bulk.status, 201, JSON.stringify(bulk.body));
  assert.equal(bulk.body.created, 2);

  const listed = await ctx.client.get(`/v3/qa-pairs?namespace_id=${bulkNs}&limit=50`);
  assert.ok(listed.items.length >= 2);
  const target = listed.items.find((item) => item.question === "What is Alpha?");
  assert.ok(target, "bulk-created qa pair missing");
  assert.equal(target.enabled, true);

  const disabled = await ctx.client.post("/v3/qa-pairs/enabled", {
    namespace_id: bulkNs,
    ids: [target.id],
    enabled: false,
  });
  assert.equal(disabled.changed, 1);
  const afterDisable = await ctx.client.get(`/v3/qa-pairs?namespace_id=${bulkNs}&limit=50`);
  assert.equal(afterDisable.items.find((item) => item.id === target.id).enabled, false);

  const reenabled = await ctx.client.post("/v3/qa-pairs/enabled", {
    namespace_id: bulkNs,
    ids: [target.id],
    enabled: true,
  });
  assert.equal(reenabled.changed, 1);
  const afterEnable = await ctx.client.get(`/v3/qa-pairs?namespace_id=${bulkNs}&limit=50`);
  assert.equal(afterEnable.items.find((item) => item.id === target.id).enabled, true);

  const csvNs = await freshNamespace("QaCsv");
  const imported = await ctx.client.request("/v3/qa-pairs/import", {
    method: "POST",
    body: multipart({ namespace_id: csvNs }, {
      name: "pairs.csv",
      mime: "text/csv",
      body: "question,answer\nWhat is A?,Alpha\nWhat is B?,Beta\n,\n",
    }),
    raw: true,
  });
  assert.equal(imported.status, 200, JSON.stringify(imported.body));
  assert.equal(imported.body.total, 2);
  assert.deepEqual(imported.body.items, [
    { question: "What is A?", answer: "Alpha" },
    { question: "What is B?", answer: "Beta" },
  ]);

  const broken = await ctx.client.request("/v3/qa-pairs/import", {
    method: "POST",
    body: multipart({ namespace_id: csvNs }, {
      name: "broken.xlsx",
      mime: "application/octet-stream",
      body: "not a workbook",
    }),
    raw: true,
  });
  assert.equal(broken.status, 400);
  assert.equal(broken.body.code, "invalid_argument");
  assert.equal(broken.body.message, "qa_file_unreadable");
});

test("lexicon smart import previews and bulk create", async () => {
  const previewNs = await freshNamespace("LexiconPreview");
  const synonymPreview = await ctx.client.request("/v3/lexicon/synonyms/import/preview", {
    method: "POST",
    body: { namespace_id: previewNs, text: "car: auto automobile\nbike: cycle" },
  });
  assertPreview(synonymPreview, ["lexicon_import_empty"], (item) => {
    assert.equal(typeof item.word, "string");
    assert.ok(Array.isArray(item.child_words));
    assert.ok(item.child_words.every((word) => typeof word === "string"));
  });

  const termPreview = await ctx.client.request("/v3/lexicon/terms/import/preview", {
    method: "POST",
    body: { namespace_id: previewNs, text: "SLA: Service level agreement" },
  });
  assertPreview(termPreview, ["lexicon_import_empty"], (item) => {
    assert.equal(typeof item.word, "string");
    assert.equal(typeof item.description, "string");
  });

  const emptyNs = await freshNamespace("LexiconEmpty");
  const emptySynonym = await ctx.client.request("/v3/lexicon/synonyms/import/preview", {
    method: "POST",
    body: { namespace_id: emptyNs, text: "none" },
  });
  assertPreview(emptySynonym, ["lexicon_import_empty"], (item) => {
    assert.equal(typeof item.word, "string");
    assert.ok(Array.isArray(item.child_words));
  });
  const emptyTerm = await ctx.client.request("/v3/lexicon/terms/import/preview", {
    method: "POST",
    body: { namespace_id: emptyNs, text: "none" },
  });
  assertPreview(emptyTerm, ["lexicon_import_empty"], (item) => {
    assert.equal(typeof item.word, "string");
    assert.equal(typeof item.description, "string");
  });

  const bulkNs = await freshNamespace("LexiconBulk");
  const synonyms = await ctx.client.request("/v3/lexicon/synonyms/bulk", {
    method: "POST",
    body: {
      namespace_id: bulkNs,
      items: [
        { word: "car", child_words: ["auto", "automobile"] },
        { word: "bike", child_words: ["cycle"] },
      ],
    },
  });
  assert.equal(synonyms.status, 200, JSON.stringify(synonyms.body));
  assert.equal(synonyms.body.created, 2);

  const terms = await ctx.client.request("/v3/lexicon/terms/bulk", {
    method: "POST",
    body: {
      namespace_id: bulkNs,
      items: [{ word: "SLA", description: "Service level agreement" }],
    },
  });
  assert.equal(terms.status, 200, JSON.stringify(terms.body));
  assert.equal(terms.body.created, 1);
});

test("graph smart import preview and bulk validation", async () => {
  const namespaceId = await freshNamespace("GraphImport");
  const graph = await ctx.client.post("/v3/graphs", {
    namespace_id: namespaceId,
    name: uniqueName("ImportGraph"),
    template: {
      tags: [{ name: "Person" }, { name: "Organization" }],
      edges: [
        { name: "WORKS_AT", source: "Person", target: "Organization" },
        { name: "KNOWS", source: "Person", target: "Person" },
      ],
    },
  });
  const graphId = graph.public_id;

  const preview = await ctx.client.request(`/v3/graphs/${graphId}/import/preview`, {
    method: "POST",
    body: { text: "Alice,Person,WORKS_AT,Acme,Organization" },
  });
  assertPreview(preview, ["graph_import_empty"], (item) => {
    for (const key of ["subject", "subject_class", "relation", "object", "object_class"]) {
      assert.equal(typeof item[key], "string");
    }
  });

  const empty = await ctx.client.request(`/v3/graphs/${graphId}/import/preview`, {
    method: "POST",
    body: { text: "none" },
  });
  assertPreview(empty, ["graph_import_empty"], (item) => {
    assert.equal(typeof item.subject, "string");
  });

  const invalidCases = [
    {
      label: "unknown class",
      item: {
        subject: "Alice",
        subject_class: "Unknown",
        relation: "WORKS_AT",
        object: "Acme",
        object_class: "Organization",
      },
      message: "graph_class_not_found",
    },
    {
      label: "unknown relation",
      item: {
        subject: "Alice",
        subject_class: "Person",
        relation: "BOGUS",
        object: "Acme",
        object_class: "Organization",
      },
      message: "graph_relation_not_found",
    },
    {
      label: "class mismatch",
      item: {
        subject: "Acme",
        subject_class: "Organization",
        relation: "WORKS_AT",
        object: "Beta",
        object_class: "Organization",
      },
      message: "graph_relation_class_mismatch",
    },
    {
      label: "self relation",
      item: {
        subject: "Alice",
        subject_class: "Person",
        relation: "KNOWS",
        object: "Alice",
        object_class: "Person",
      },
      message: "graph_self_relation",
    },
    {
      label: "blank field",
      item: {
        subject: "   ",
        subject_class: "Person",
        relation: "WORKS_AT",
        object: "Acme",
        object_class: "Organization",
      },
      message: "graph_import_field_invalid",
    },
  ];
  for (const { label, item, message } of invalidCases) {
    const response = await ctx.client.request(`/v3/graphs/${graphId}/import/bulk`, {
      method: "POST",
      body: { items: [item] },
    });
    assert.equal(response.status, 400, `${label}: ${JSON.stringify(response.body)}`);
    assert.equal(response.body.code, "invalid_argument", label);
    assert.equal(response.body.message, message, label);
  }

  const created = await ctx.client.request(`/v3/graphs/${graphId}/import/bulk`, {
    method: "POST",
    body: {
      items: [
        {
          subject: "Alice",
          subject_class: "Person",
          relation: "WORKS_AT",
          object: "Acme",
          object_class: "Organization",
        },
      ],
    },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.created, 1);
  assert.ok(Array.isArray(created.body.node_ids));
  assert.equal(created.body.node_ids.length, 2);
  assert.ok(created.body.node_ids.every((id) => typeof id === "string"));

  const duplicate = await ctx.client.request(`/v3/graphs/${graphId}/import/bulk`, {
    method: "POST",
    body: {
      items: [
        {
          subject: "Alice",
          subject_class: "Person",
          relation: "WORKS_AT",
          object: "Acme",
          object_class: "Organization",
        },
      ],
    },
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.code, "conflict");
  assert.equal(duplicate.body.message, "graph_relation_exists");
});

test("disabled tag plugin rejects smart import writes but reads stay open", async () => {
  const namespaceId = await freshNamespace("DisabledImport");
  await ctx.client.put(`/v3/namespaces/${namespaceId}/plugins/document.tags`, {
    enabled: false,
  });

  const blocked = await ctx.client.request("/v3/tags/bulk", {
    method: "POST",
    body: {
      namespace_id: namespaceId,
      items: [{ group: "Category", name: "BlockedTag" }],
    },
  });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, "plugin_disabled");
  assert.equal(blocked.body.message, "plugin_disabled:document.tags");

  const read = await ctx.client.get(`/v3/tag-groups?namespace_id=${namespaceId}`);
  assert.ok(Array.isArray(read.items));
});
