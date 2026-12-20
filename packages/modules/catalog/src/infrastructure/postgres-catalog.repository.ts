import { sql } from "kysely";
import type { Db } from "@corekg/framework";
import type { SensitivityLevel } from "@corekg/permission";
import type {
  CatalogAsset,
  CatalogAssetType,
  DataClass,
  LineageRelation,
  RetentionDeleteMode,
} from "../domain/catalog.js";
import type {
  CatalogRepository,
  Executor,
  FindAssetByKeyInput,
  ListAssetsInput,
  NewCatalogAsset,
  RetentionPolicyRecord,
  Trx,
} from "../application/ports.js";

interface AssetRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  asset_type: CatalogAssetType;
  owner_module: string;
  owner_key: string;
  display_name: string | null;
  description: string | null;
  sensitivity: SensitivityLevel;
  retention_class: DataClass;
  metadata: unknown;
  status: CatalogAsset["status"];
  created_by: string;
  created_at: Date;
  updated_at: Date;
}

const assetOf = (row: AssetRow): CatalogAsset => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  assetType: row.asset_type,
  ownerModule: row.owner_module,
  ownerKey: row.owner_key,
  displayName: row.display_name,
  description: row.description,
  sensitivity: row.sensitivity,
  retentionClass: row.retention_class,
  metadata: (row.metadata ?? {}) as Record<string, unknown>,
  status: row.status,
  createdBy: Number(row.created_by),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const ASSET_COLUMNS = `
  id, public_id, org_id, namespace_id, asset_type, owner_module, owner_key,
  display_name, description, sensitivity, retention_class, metadata, status,
  created_by, created_at, updated_at`;

interface PolicyRow {
  id: string;
  public_id: string;
  org_id: string;
  namespace_id: string;
  data_class: DataClass;
  retain_days: number;
  delete_mode: RetentionDeleteMode;
  version: number;
  status: RetentionPolicyRecord["status"];
}

const policyOf = (row: PolicyRow): RetentionPolicyRecord => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  namespaceId: Number(row.namespace_id),
  dataClass: row.data_class,
  retainDays: row.retain_days,
  deleteMode: row.delete_mode,
  version: row.version,
  status: row.status,
});

export class PostgresCatalogRepository implements CatalogRepository {
  constructor(readonly db: Db) {}

  async findActiveByKey(
    executor: Executor,
    input: {
      orgId: number;
      namespaceId: number;
      assetType: CatalogAssetType;
      ownerModule: string;
      ownerKey: string;
    },
  ): Promise<CatalogAsset | null> {
    const rows = await sql<AssetRow>`
      select ${sql.raw(ASSET_COLUMNS)} from catalog_assets
      where org_id = ${input.orgId} and namespace_id = ${input.namespaceId}
        and asset_type = ${input.assetType} and owner_module = ${input.ownerModule}
        and owner_key = ${input.ownerKey} and status = 'active'
      limit 1
    `.execute(executor);
    return rows.rows[0] === undefined ? null : assetOf(rows.rows[0]);
  }

  async findActiveByOwner(
    executor: Executor,
    input: FindAssetByKeyInput,
  ): Promise<CatalogAsset | null> {
    const rows = await sql<AssetRow>`
      select ${sql.raw(ASSET_COLUMNS)} from catalog_assets
      where org_id = ${input.orgId} and namespace_id = ${input.namespaceId}
        and owner_module = ${input.ownerModule} and owner_key = ${input.ownerKey}
        and status = 'active'
        ${input.assetType === undefined ? sql`` : sql`and asset_type = ${input.assetType}`}
      limit 1
    `.execute(executor);
    return rows.rows[0] === undefined ? null : assetOf(rows.rows[0]);
  }

  async insertAsset(trx: Trx, input: NewCatalogAsset): Promise<CatalogAsset> {
    const rows = await sql<AssetRow>`
      insert into catalog_assets (
        public_id, org_id, namespace_id, asset_type, owner_module, owner_key,
        display_name, description, sensitivity, retention_class, metadata, created_by
      ) values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.assetType},
        ${input.ownerModule}, ${input.ownerKey}, ${input.displayName},
        ${input.description}, ${input.sensitivity}, ${input.retentionClass},
        ${JSON.stringify(input.metadata)}::jsonb, ${input.createdBy}
      )
      returning ${sql.raw(ASSET_COLUMNS)}
    `.execute(trx);
    return assetOf(rows.rows[0]!);
  }

  async setStatus(trx: Trx, assetId: number, status: CatalogAsset["status"]): Promise<void> {
    await sql`
      update catalog_assets set status = ${status}, updated_at = now() where id = ${assetId}
    `.execute(trx);
  }

  async findByIds(executor: Executor, orgId: number, ids: number[]): Promise<CatalogAsset[]> {
    if (ids.length === 0) return [];
    const rows = await sql<AssetRow>`
      select ${sql.raw(ASSET_COLUMNS)} from catalog_assets
      where org_id = ${orgId} and id = any(${sql.val(ids)}::bigint[])
    `.execute(executor);
    return rows.rows.map(assetOf);
  }

  async findByPublicId(
    executor: Executor,
    orgId: number,
    publicId: string,
  ): Promise<CatalogAsset | null> {
    const rows = await sql<AssetRow>`
      select ${sql.raw(ASSET_COLUMNS)} from catalog_assets
      where org_id = ${orgId} and public_id = ${publicId}
      limit 1
    `.execute(executor);
    return rows.rows[0] === undefined ? null : assetOf(rows.rows[0]);
  }

  async insertLineageEdge(
    trx: Trx,
    input: {
      publicId: string;
      orgId: number;
      namespaceId: number;
      fromAssetId: number;
      toAssetId: number;
      relation: LineageRelation;
      detail: Record<string, unknown>;
      actorType: string | null;
      actorId: number | null;
    },
  ): Promise<void> {
    await sql`
      insert into catalog_lineage_edges (
        public_id, org_id, namespace_id, from_asset_id, to_asset_id,
        relation, detail, actor_type, actor_id
      ) values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId},
        ${input.fromAssetId}, ${input.toAssetId}, ${input.relation},
        ${JSON.stringify(input.detail)}::jsonb, ${input.actorType}, ${input.actorId}
      )
    `.execute(trx);
  }

  async findLineageEdges(
    executor: Executor,
    orgId: number,
    assetIds: number[],
  ): Promise<
    Array<{ fromAssetId: number; toAssetId: number; relation: LineageRelation; detail: Record<string, unknown> }>
  > {
    if (assetIds.length === 0) return [];
    const rows = await sql<{
      from_asset_id: string;
      to_asset_id: string;
      relation: LineageRelation;
      detail: unknown;
    }>`
      select from_asset_id, to_asset_id, relation, detail from catalog_lineage_edges
      where org_id = ${orgId} and status = 'active'
        and (from_asset_id = any(${sql.val(assetIds)}::bigint[])
          or to_asset_id = any(${sql.val(assetIds)}::bigint[]))
    `.execute(executor);
    return rows.rows.map((row) => ({
      fromAssetId: Number(row.from_asset_id),
      toAssetId: Number(row.to_asset_id),
      relation: row.relation,
      detail: (row.detail ?? {}) as Record<string, unknown>,
    }));
  }

  async listActive(executor: Executor, input: ListAssetsInput): Promise<CatalogAsset[]> {
    const rows = await sql<AssetRow>`
      select ${sql.raw(ASSET_COLUMNS)} from catalog_assets
      where org_id = ${input.orgId} and status = 'active'
        and namespace_id = any(${sql.val(input.namespaceIds)}::bigint[])
        ${input.assetTypes === undefined
          ? sql``
          : sql`and asset_type = any(${sql.val(input.assetTypes)}::varchar[])`}
        and (
          sensitivity = any(${sql.val(input.sensitivityLevels)}::varchar[])
          or (sensitivity = 'restricted' and id = any(${sql.val(input.restrictedAllowIds)}::bigint[]))
        )
      order by created_at desc, id desc
      limit ${input.limit} offset ${input.offset}
    `.execute(executor);
    return rows.rows.map(assetOf);
  }

  async findActivePolicy(
    executor: Executor,
    orgId: number,
    namespaceId: number,
    dataClass: DataClass,
  ): Promise<RetentionPolicyRecord | null> {
    const rows = await sql<PolicyRow>`
      select id, public_id, org_id, namespace_id, data_class, retain_days,
        delete_mode, version, status
      from retention_policies
      where org_id = ${orgId} and namespace_id = ${namespaceId}
        and data_class = ${dataClass} and status = 'active'
      limit 1
    `.execute(executor);
    return rows.rows[0] === undefined ? null : policyOf(rows.rows[0]);
  }

  async insertPolicy(
    trx: Trx,
    input: {
      publicId: string;
      orgId: number;
      namespaceId: number;
      dataClass: DataClass;
      retainDays: number;
      deleteMode: RetentionDeleteMode;
      version: number;
      createdBy: number;
    },
  ): Promise<RetentionPolicyRecord> {
    const rows = await sql<PolicyRow>`
      insert into retention_policies (
        public_id, org_id, namespace_id, data_class, retain_days,
        delete_mode, version, created_by
      ) values (
        ${input.publicId}, ${input.orgId}, ${input.namespaceId}, ${input.dataClass},
        ${input.retainDays}, ${input.deleteMode}, ${input.version}, ${input.createdBy}
      )
      returning id, public_id, org_id, namespace_id, data_class, retain_days,
        delete_mode, version, status
    `.execute(trx);
    return policyOf(rows.rows[0]!);
  }

  async archivePolicy(trx: Trx, policyId: number): Promise<void> {
    await sql`
      update retention_policies set status = 'archived', updated_at = now() where id = ${policyId}
    `.execute(trx);
  }
}
