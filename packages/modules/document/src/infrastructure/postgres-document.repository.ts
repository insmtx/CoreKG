import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { Document, DocumentNode, DocumentVersion } from "../domain/document.js";
import type {
  DocumentRepository,
  DocumentTreeNode,
  ListDocumentsFilter,
  Trx,
} from "../application/ports.js";

interface DocumentRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  source_id: string | null;
  title: string;
  mime_type: string;
  current_version_id: string | null;
  status: Document["status"];
  deleted_at: Date | null;
  created_at: Date;
}

interface VersionRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  document_id: string;
  version_no: number;
  content_hash: string;
  size: string;
  mime_type: string;
  storage_uri: string;
  ir_uri: string;
  parser_version: string;
  content_kind: DocumentVersion["contentKind"];
  parse_status: DocumentVersion["parseStatus"];
  index_status: DocumentVersion["indexStatus"];
  index_error: string;
  status: DocumentVersion["status"];
  parse_error: string;
  page_count: number;
  chunk_count: number;
  parse_duration_ms: string;
  index_duration_ms: string;
  created_at: Date;
}

interface NodeRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  document_id: string | null;
  parent_id: string | null;
  name: string;
  is_dir: boolean;
  sort: number;
  deleted_at: Date | null;
  created_at: Date;
}

const namespaceIdOf = (row: { namespace_id: string | null }): number =>
  Number(row.namespace_id);

const documentOf = (row: DocumentRow): Document => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: namespaceIdOf(row),
  sourceId: row.source_id === null ? null : Number(row.source_id),
  title: row.title,
  mimeType: row.mime_type,
  currentVersionId: row.current_version_id === null ? null : Number(row.current_version_id),
  status: row.status,
  deletedAt: row.deleted_at,
  createdAt: row.created_at,
});

const versionOf = (row: VersionRow): DocumentVersion => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: namespaceIdOf(row),
  documentId: Number(row.document_id),
  versionNo: row.version_no,
  contentHash: row.content_hash,
  size: Number(row.size),
  mimeType: row.mime_type,
  storageUri: row.storage_uri,
  irUri: row.ir_uri,
  parserVersion: row.parser_version,
  contentKind: row.content_kind,
  parseStatus: row.parse_status,
  indexStatus: row.index_status,
  indexError: row.index_error,
  status: row.status,
  parseError: row.parse_error,
  pageCount: Number(row.page_count ?? 0),
  chunkCount: Number(row.chunk_count ?? 0),
  parseDurationMs: Number(row.parse_duration_ms ?? 0),
  indexDurationMs: Number(row.index_duration_ms ?? 0),
  createdAt: row.created_at,
});

const nodeOf = (row: NodeRow): DocumentNode => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: namespaceIdOf(row),
  documentId: row.document_id === null ? null : Number(row.document_id),
  parentId: row.parent_id === null ? null : Number(row.parent_id),
  name: row.name,
  isDir: row.is_dir,
  sort: row.sort,
  deletedAt: row.deleted_at,
  createdAt: row.created_at,
});

export class PostgresDocumentRepository implements DocumentRepository {
  constructor(private readonly db: Db) {}

  async createDocument(trx: Trx, input: {
    publicId: string;
    orgId: number;
    namespaceId: number;
    sourceId: number | null;
    title: string;
    mimeType: string;
    metadata?: unknown;
  }): Promise<Document> {
    const result = await sql<DocumentRow>`
      insert into documents (
        public_id, org_id, namespace_id, source_id, title, mime_type, metadata, dept_id
      ) values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.sourceId},
        ${input.title}, ${input.mimeType},
        ${JSON.stringify(input.metadata ?? {})}::jsonb,
        (select dept_id from namespaces where id = ${input.namespaceId})
      ) returning *
    `.execute(trx);
    return documentOf(result.rows[0]!);
  }

  async createVersion(trx: Trx, input: {
    publicId: string;
    orgId: number;
    namespaceId: number;
    documentId: number;
    versionNo: number;
    contentHash: string;
    size: number;
    mimeType: string;
    storageUri: string;
  }): Promise<DocumentVersion> {
    const result = await sql<VersionRow>`
      insert into document_versions (
        public_id, org_id, namespace_id, document_id, version_no, content_hash,
        size, mime_type, storage_uri
      ) values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.documentId},
        ${input.versionNo}, ${input.contentHash}, ${input.size}, ${input.mimeType},
        ${input.storageUri}
      ) returning *
    `.execute(trx);
    return versionOf(result.rows[0]!);
  }

  async findDocumentAnyStatus(
    orgId: number,
    namespaceId: number,
    publicId: string,
  ): Promise<Document | undefined> {
    const result = await sql<DocumentRow>`
      select * from documents
      where org_id = ${orgId} and namespace_id = ${namespaceId} and public_id = ${publicId}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : documentOf(result.rows[0]);
  }

  async findDocumentByPublicId(orgId: number, publicId: string): Promise<Document | undefined> {
    const result = await sql<DocumentRow>`
      select * from documents where org_id = ${orgId} and public_id = ${publicId}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : documentOf(result.rows[0]);
  }

  async findDocumentById(id: number): Promise<Document | undefined> {
    const result = await sql<DocumentRow>`
      select * from documents where id = ${id}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : documentOf(result.rows[0]);
  }

  async listDocuments(namespaceId: number, filter: ListDocumentsFilter): Promise<Document[]> {
    const q = filter.q ?? "";
    const cursor = filter.cursor ?? null;
    const parentId = filter.parentId ?? 0;
    const result = await sql<DocumentRow>`
      select d.* from documents d
      join document_nodes n on n.document_id = d.id and n.deleted_at is null
      where d.namespace_id = ${namespaceId}
        and d.status = 'active'
        and coalesce(n.parent_id, 0) = ${parentId}
        and (${q} = '' or d.title ilike '%' || ${q} || '%')
        and (${cursor}::bigint is null or d.id < ${cursor}::bigint)
      order by d.id desc
      limit ${filter.limit}
    `.execute(this.db);
    return result.rows.map(documentOf);
  }

  async findVersionByHash(
    documentId: number,
    contentHash: string,
  ): Promise<DocumentVersion | undefined> {
    const result = await sql<VersionRow>`
      select * from document_versions
      where document_id = ${documentId} and content_hash = ${contentHash}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : versionOf(result.rows[0]);
  }

  async findVersionByNamespaceHash(
    namespaceId: number,
    contentHash: string,
  ): Promise<DocumentVersion | undefined> {
    const result = await sql<VersionRow>`
      select v.*
      from document_versions v
      join documents d on d.id = v.document_id
      where v.namespace_id = ${namespaceId}
        and v.content_hash = ${contentHash}
        and d.status = 'active'
        and v.status = 'active'
      order by v.id desc
      limit 1
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : versionOf(result.rows[0]);
  }

  async findVersionByNo(
    documentId: number,
    versionNo: number,
  ): Promise<DocumentVersion | undefined> {
    const result = await sql<VersionRow>`
      select * from document_versions
      where document_id = ${documentId} and version_no = ${versionNo}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : versionOf(result.rows[0]);
  }

  async findVersionById(id: number): Promise<DocumentVersion | undefined> {
    const result = await sql<VersionRow>`
      select * from document_versions where id = ${id}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : versionOf(result.rows[0]);
  }

  async setIndexStatus(
    versionId: number,
    status: DocumentVersion["indexStatus"],
    error: string,
  ): Promise<void> {
    await sql`
      update document_versions
      set index_status = ${status}, index_error = ${error}, updated_at = now()
      where id = ${versionId}
    `.execute(this.db);
  }

  async setIndexStats(
    versionId: number,
    stats: { chunkCount: number; durationMs: number },
  ): Promise<void> {
    await sql`
      update document_versions set
        chunk_count = greatest(0, ${stats.chunkCount}),
        index_duration_ms = greatest(0, ${Math.round(stats.durationMs)}),
        updated_at = now()
      where id = ${versionId}
    `.execute(this.db);
  }

  async resetVersionForReparse(trx: Trx, versionId: number): Promise<void> {
    await sql`
      update document_versions set
        parse_status = 'uploaded', parse_error = '', parse_started_at = null,
        parse_duration_ms = 0, index_status = 'pending', index_error = '',
        index_duration_ms = 0, updated_at = now()
      where id = ${versionId} and status = 'active'
    `.execute(trx);
  }

  async listVersions(documentId: number): Promise<DocumentVersion[]> {
    const result = await sql<VersionRow>`
      select * from document_versions
      where document_id = ${documentId}
      order by version_no desc
    `.execute(this.db);
    return result.rows.map(versionOf);
  }

  async setCurrentVersion(
    trx: Trx,
    documentId: number,
    versionId: number,
  ): Promise<{ previousVersionId: number | null }> {
    const current = await sql<{ current_version_id: string | null }>`
      select current_version_id from documents where id = ${documentId} for update
    `.execute(trx);
    const previous = current.rows[0]?.current_version_id ?? null;
    await sql`
      update documents set current_version_id = ${versionId}, updated_at = now()
      where id = ${documentId}
    `.execute(trx);
    await sql`
      update document_versions set status = 'active', updated_at = now()
      where id = ${versionId} and status = 'superseded'
    `.execute(trx);
    if (previous !== null && Number(previous) !== versionId) {
      await sql`
        update document_versions set status = 'superseded', updated_at = now()
        where id = ${Number(previous)} and status = 'active'
      `.execute(trx);
    }
    // Defensive: only the newly selected version may remain active.
    await sql`
      update document_versions set status = 'superseded', updated_at = now()
      where document_id = ${documentId} and id <> ${versionId} and status = 'active'
    `.execute(trx);
    return { previousVersionId: previous === null ? null : Number(previous) };
  }

  async markDeleted(trx: Trx, documentId: number, now: Date): Promise<void> {
    await sql`
      update documents set status = 'deleted', deleted_at = ${now}, updated_at = now()
      where id = ${documentId} and status = 'active'
    `.execute(trx);
    await sql`
      update document_nodes set deleted_at = ${now}, updated_at = now()
      where document_id = ${documentId} and deleted_at is null
    `.execute(trx);
  }

  async invalidateEvidences(trx: Trx, documentId: number): Promise<number> {
    const result = await sql`
      update evidences set status = 'invalid'
      where document_id = ${documentId} and status = 'active'
    `.execute(trx);
    return Number(result.numAffectedRows ?? 0);
  }

  async storageUris(documentId: number): Promise<string[]> {
    const result = await sql<{ storage_uri: string; ir_uri: string }>`
      select storage_uri, ir_uri from document_versions where document_id = ${documentId}
    `.execute(this.db);
    return result.rows.flatMap((row) => [row.storage_uri, row.ir_uri].filter((uri) => uri !== ""));
  }

  async purge(trx: Trx, documentId: number): Promise<void> {
    await sql`
      delete from evidence_links where evidence_id in (
        select id from evidences where document_id = ${documentId}
      )
    `.execute(trx);
    await sql`delete from evidences where document_id = ${documentId}`.execute(trx);
    await sql`delete from document_versions where document_id = ${documentId}`.execute(trx);
    await sql`delete from document_nodes where document_id = ${documentId}`.execute(trx);
    await sql`delete from documents where id = ${documentId}`.execute(trx);
  }

  async findNodeByName(
    namespaceId: number,
    parentId: number | null,
    name: string,
  ): Promise<DocumentNode | undefined> {
    const result = await sql<NodeRow>`
      select * from document_nodes
      where namespace_id = ${namespaceId}
        and coalesce(parent_id, 0) = ${parentId ?? 0}
        and name = ${name}
        and deleted_at is null
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : nodeOf(result.rows[0]);
  }

  async findNode(
    orgId: number,
    namespaceId: number,
    publicId: string,
  ): Promise<DocumentNode | undefined> {
    const result = await sql<NodeRow>`
      select * from document_nodes
      where org_id = ${orgId} and namespace_id = ${namespaceId} and public_id = ${publicId}
        and deleted_at is null
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : nodeOf(result.rows[0]);
  }

  async findNodeById(id: number): Promise<DocumentNode | undefined> {
    const result = await sql<NodeRow>`
      select * from document_nodes where id = ${id} and deleted_at is null
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : nodeOf(result.rows[0]);
  }

  async findNodeByPublicId(
    orgId: number,
    publicId: string,
  ): Promise<DocumentNode | undefined> {
    const result = await sql<NodeRow>`
      select * from document_nodes
      where org_id = ${orgId} and public_id = ${publicId} and deleted_at is null
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : nodeOf(result.rows[0]);
  }

  async createNode(trx: Trx, input: {
    publicId: string;
    orgId: number;
    namespaceId: number;
    documentId: number | null;
    parentId: number | null;
    name: string;
    isDir: boolean;
    sort?: number;
  }): Promise<DocumentNode> {
    const result = await sql<NodeRow>`
      insert into document_nodes (
        public_id, org_id, namespace_id, document_id, parent_id, name, is_dir, sort
      ) values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.documentId},
        ${input.parentId}, ${input.name}, ${input.isDir}, ${input.sort ?? 0}
      ) returning *
    `.execute(trx);
    return nodeOf(result.rows[0]!);
  }

  async tree(namespaceId: number, parentId: number | null): Promise<DocumentTreeNode[]> {
    const result = await sql<NodeRow & {
      parent_public_id: string | null;
      document_public_id: string | null;
    }>`
      select n.*, p.public_id as parent_public_id, d.public_id as document_public_id
      from document_nodes n
      left join document_nodes p on p.id = n.parent_id
      left join documents d on d.id = n.document_id
      where n.namespace_id = ${namespaceId}
        and coalesce(n.parent_id, 0) = ${parentId ?? 0}
        and n.deleted_at is null
      order by n.is_dir desc, n.sort asc, n.name asc
    `.execute(this.db);
    return result.rows.map((row) => ({
      ...nodeOf(row),
      parentPublicId: row.parent_public_id,
      documentPublicId: row.document_public_id,
    }));
  }

  async renameNode(trx: Trx, nodeId: number, name: string): Promise<DocumentNode> {
    const result = await sql<NodeRow>`
      update document_nodes set name = ${name}, updated_at = now()
      where id = ${nodeId} and deleted_at is null
      returning *
    `.execute(trx);
    return nodeOf(result.rows[0]!);
  }

  async moveNode(trx: Trx, nodeId: number, parentId: number | null): Promise<DocumentNode> {
    const result = await sql<NodeRow>`
      update document_nodes set parent_id = ${parentId}, updated_at = now()
      where id = ${nodeId} and deleted_at is null
      returning *
    `.execute(trx);
    return nodeOf(result.rows[0]!);
  }

  async isDescendant(namespaceId: number, nodeId: number, candidateParentId: number): Promise<boolean> {
    const result = await sql<{ id: string }>`
      with recursive ancestors as (
        select id, parent_id from document_nodes
        where id = ${candidateParentId} and namespace_id = ${namespaceId}
        union all
        select n.id, n.parent_id from document_nodes n
        join ancestors a on n.id = a.parent_id
      )
      select id from ancestors where id = ${nodeId}
    `.execute(this.db);
    return result.rows.length > 0;
  }

  async deleteNode(trx: Trx, nodeId: number, now: Date): Promise<void> {
    await sql`
      with recursive subtree as (
        select id from document_nodes where id = ${nodeId} and deleted_at is null
        union all
        select n.id from document_nodes n join subtree s on n.parent_id = s.id
        where n.deleted_at is null
      )
      update document_nodes set deleted_at = ${now}, updated_at = now()
      where id in (select id from subtree)
    `.execute(trx);
    await sql`
      with recursive subtree as (
        select id from document_nodes where id = ${nodeId}
        union all
        select n.id from document_nodes n join subtree s on n.parent_id = s.id
      ),
      docs as (
        update documents set status = 'deleted', deleted_at = ${now}, updated_at = now()
        where id in (
          select document_id from document_nodes
          where id in (select id from subtree) and document_id is not null
        ) and status = 'active'
        returning id
      )
      update evidences set status = 'invalid'
      where status = 'active' and document_id in (select id from docs)
    `.execute(trx);
  }
}
