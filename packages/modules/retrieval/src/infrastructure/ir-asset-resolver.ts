import { sql } from "kysely";
import type { Db, ObjectStoragePort } from "@corekg/framework";
import type { RetrievalAssetPort } from "../application/ports.js";
import type { RetrievalContentBlock } from "../domain/retrieval.js";

interface VersionIrRow {
  public_id: string;
  document_public_id: string;
  version_no: number | string;
  ir_uri: string | null;
}

interface RawIrBlock {
  id?: unknown;
  type?: unknown;
  text?: unknown;
  location?: { page?: unknown; bbox?: unknown } | null;
  table?: { header_rows?: unknown; cells?: unknown } | null;
  figure?: { storage_uri?: unknown; caption?: unknown } | null;
}

/**
 * Reads the authoritative IR JSON for hit versions and returns structured
 * table/figure/text blocks. Missing or unreadable IR simply yields no blocks;
 * retrieval itself still returns the text passage.
 */
export function createIrAssetResolver(deps: {
  db: Db;
  storage: ObjectStoragePort;
}): RetrievalAssetPort {
  return {
    async resolve({ orgId, items }) {
      const result = new Map<number, RetrievalContentBlock[]>();
      if (items.length === 0) return result;
      const versionIds = [
        ...new Set(
          items
            .map((item) => item.documentVersionPublicId)
            .filter((id) => id !== ""),
        ),
      ];
      if (versionIds.length === 0) return result;

      let rows: VersionIrRow[] = [];
      try {
        const query = await sql<VersionIrRow>`
          select v.public_id, d.public_id as document_public_id, v.version_no, v.ir_uri
          from document_versions v
          join documents d on d.id = v.document_id
          where v.org_id = ${orgId}
            and v.public_id = any(${versionIds}::text[])
        `.execute(deps.db);
        rows = query.rows;
      } catch {
        return result;
      }
      const versions = new Map(rows.map((row) => [row.public_id, row]));
      const blockCache = new Map<string, Map<string, RawIrBlock>>();
      for (const item of items) {
        if (item.blockRefs.length === 0) continue;
        const version = versions.get(item.documentVersionPublicId);
        if (version === undefined || version.ir_uri === null || version.ir_uri === "") {
          continue;
        }
        let blocks = blockCache.get(version.public_id);
        if (blocks === undefined) {
          blocks = await loadBlocks(deps.storage, version.ir_uri);
          blockCache.set(version.public_id, blocks);
        }
        const out: RetrievalContentBlock[] = [];
        for (const ref of item.blockRefs) {
          const block = blocks.get(ref);
          if (block === undefined) continue;
          const content = convertBlock(block, version);
          if (content !== undefined) out.push(content);
        }
        if (out.length > 0) result.set(item.key, out);
      }
      return result;
    },
  };
}

async function loadBlocks(
  storage: ObjectStoragePort,
  irUri: string,
): Promise<Map<string, RawIrBlock>> {
  const map = new Map<string, RawIrBlock>();
  try {
    const key = storage.keyOf(irUri);
    const raw = await storage.get(key);
    const parsed = JSON.parse(raw.toString("utf8")) as { blocks?: unknown };
    if (!Array.isArray(parsed.blocks)) return map;
    for (const block of parsed.blocks) {
      if (typeof block !== "object" || block === null || Array.isArray(block)) continue;
      const candidate = block as RawIrBlock;
      if (typeof candidate.id === "string" && candidate.id !== "") {
        map.set(candidate.id, candidate);
      }
    }
  } catch {
    return map;
  }
  return map;
}

function convertBlock(
  block: RawIrBlock,
  version: VersionIrRow,
): RetrievalContentBlock | undefined {
  const id = typeof block.id === "string" ? block.id : "";
  if (id === "") return undefined;
  const type = typeof block.type === "string" ? block.type : "unknown";
  const page = numberOrNull(block.location?.page);
  const bbox = bboxOf(block.location?.bbox);
  if (type === "table" && typeof block.table === "object" && block.table !== null) {
    const cells = cellsOf(block.table.cells);
    if (cells.length > 0) {
      return {
        block_id: id,
        type,
        page,
        bbox,
        table: {
          header_rows: nonNegativeInt(block.table.header_rows),
          cells,
        },
      };
    }
  }
  if (type === "figure") {
    const figure = block.figure ?? {};
    const caption =
      (typeof figure.caption === "string" ? figure.caption.trim() : "") ||
      (typeof block.text === "string" ? block.text.trim() : "");
    const storageUri =
      typeof figure.storage_uri === "string" ? figure.storage_uri : "";
    const imageUrl = isPersistedAssetUri(storageUri)
      ? `/v3/documents/${encodeURIComponent(version.document_public_id)}/versions/${Number(version.version_no)}/blocks/${encodeURIComponent(id)}/asset`
      : null;
    return {
      block_id: id,
      type,
      page,
      bbox,
      ...(caption === "" ? {} : { text: caption }),
      figure: { caption, image_url: imageUrl },
    };
  }
  if (typeof block.text === "string" && block.text.trim() !== "") {
    return {
      block_id: id,
      type,
      page,
      bbox,
      text: block.text,
    };
  }
  return undefined;
}

function cellsOf(value: unknown): string[][] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((row): row is unknown[] => Array.isArray(row))
    .map((row) => row.map((cell) => (cell === null || cell === undefined ? "" : String(cell))));
}

function numberOrNull(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function nonNegativeInt(value: unknown): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
}

function bboxOf(value: unknown): [number, number, number, number] | null {
  if (!Array.isArray(value) || value.length !== 4) return null;
  const numbers = value.map(Number);
  if (numbers.some((item) => !Number.isFinite(item))) return null;
  return numbers as [number, number, number, number];
}

function isPersistedAssetUri(uri: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(uri);
}
