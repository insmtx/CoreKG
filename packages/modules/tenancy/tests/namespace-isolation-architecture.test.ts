import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = join(import.meta.dirname, "../../../..");
const infrastructureDirs = [
  "packages/modules/document/src/infrastructure",
  "packages/modules/passage/src/infrastructure",
  "packages/modules/evidence/src/infrastructure",
  "packages/modules/pipeline/src/infrastructure",
  "packages/modules/source/src/infrastructure",
  "packages/modules/catalog/src/infrastructure",
  "packages/modules/storage/src/infrastructure",
];
const coreTables = [
  "documents",
  "document_versions",
  "document_nodes",
  "passages",
  "chunks",
  "evidences",
  "catalog_assets",
  "storage_files",
];

/**
 * Pre-existing direct-id statements that are reached only after a
 * namespace-scoped authorization lookup. The ratchet forbids increasing them;
 * any new core-table query must carry namespace_id itself.
 */
const LEGACY_UNQUALIFIED: Record<string, number> = {
  "packages/modules/document/src/infrastructure/postgres-document.repository.ts": 27,
  "packages/modules/passage/src/infrastructure/postgres-passage.repository.ts": 24,
  "packages/modules/evidence/src/infrastructure/postgres-evidence.repository.ts": 4,
  "packages/modules/pipeline/src/infrastructure/postgres-document-version.port.ts": 2,
  "packages/modules/pipeline/src/infrastructure/postgres-pipeline.repository.ts": 1,
  "packages/modules/source/src/infrastructure/postgres-source.repository.ts": 3,
  "packages/modules/catalog/src/infrastructure/postgres-catalog.repository.ts": 3,
  "packages/modules/storage/src/infrastructure/postgres-storage.repository.ts": 4,
};

const SQL_TEMPLATE = /\bsql(?:<[^>]*>)?`([\s\S]*?)`/g;

function unqualifiedCoreQueries(source: string): string[] {
  const matches: string[] = [];
  let match: RegExpExecArray | null;
  SQL_TEMPLATE.lastIndex = 0;
  while ((match = SQL_TEMPLATE.exec(source)) !== null) {
    const query = match[1] ?? "";
    const trimmed = query.trim();
    if (!/^(select|update|delete)\b/i.test(trimmed)) {
      continue;
    }
    const touchesCore = coreTables.some((table) =>
      new RegExp(`\\b${table}\\b`).test(query),
    );
    if (touchesCore && !/\bnamespace_id\b/.test(query)) {
      matches.push(trimmed.slice(0, 120).replace(/\s+/g, " "));
    }
  }
  return matches;
}

describe("namespace isolation architecture", () => {
  it("does not add namespace-unqualified core table queries", () => {
    const violations: string[] = [];
    for (const dir of infrastructureDirs) {
      const absolute = join(repoRoot, dir);
      for (const file of readdirSync(absolute).filter((name) => name.endsWith(".ts"))) {
        const relative = `${dir}/${file}`;
        const matches = unqualifiedCoreQueries(readFileSync(join(absolute, file), "utf8"));
        const allowed = LEGACY_UNQUALIFIED[relative] ?? 0;
        if (matches.length > allowed) {
          violations.push(
            `${relative}: ${matches.length} > ${allowed} (${matches.slice(allowed).join(" | ")})`,
          );
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("keeps documented cross-namespace sharing migrations as known gaps", () => {
    // These existing mechanisms conflict with the frozen no-sharing decision
    // and are tracked in the decision docs for later convergence; new code
    // must not add more tables/columns of this shape.
    const sharingTables = [
      "database/migrations/v3.2_0004__contract_namespace.sql",
    ];
    const source = sharingTables
      .map((file) => readFileSync(join(repoRoot, file), "utf8"))
      .join("\n");
    expect(source).toContain("namespace_grants");
    expect(source).toContain("public_scope");
  });
});
