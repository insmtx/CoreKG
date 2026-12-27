import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { App, Button, Checkbox, Form, Input, Modal, Segmented, Select, Space, Table, Tag } from 'antd'
import { useTranslation } from 'react-i18next'
import type { OntologyLayerDto, OntologySummaryDto } from '@corekg/contracts'
import { createOntology, deleteOntology, listOntologies } from '@/api/v3/domains/ontology'
import { PageState } from '../components/PageState'

const K = 'v3.admin.pages.ontologies'

interface OntologyFamilyGroup {
  family_public_id: string
  name: string
  layer: OntologyLayerDto
  parent_family_public_id: string | null
  versions: OntologySummaryDto[]
}

/** Org-level ontology version list; customer drafts are created here. */
export function OntologyManagementPage() {
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [items, setItems] = useState<OntologySummaryDto[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [layer, setLayer] = useState<OntologyLayerDto | undefined>(undefined)
  const [includeArchived, setIncludeArchived] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [parentOptions, setParentOptions] = useState<Array<{ value: string; label: string }>>([])
  const [deleteTarget, setDeleteTarget] = useState<OntologySummaryDto | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [view, setView] = useState<'list' | 'family'>('list')
  const [form] = Form.useForm<{ name: string; description?: string; parent_family_id?: string }>()

  // Family view groups versions by family_public_id (task 2.6 ruling 3).
  const families = useMemo<OntologyFamilyGroup[]>(() => {
    const groups = new Map<string, OntologySummaryDto[]>()
    for (const item of items) {
      const list = groups.get(item.family_public_id) ?? []
      list.push(item)
      groups.set(item.family_public_id, list)
    }
    return [...groups.entries()].map(([familyPublicId, versions]) => ({
      family_public_id: familyPublicId,
      name: versions[0]!.name,
      layer: versions[0]!.layer,
      parent_family_public_id: versions[0]!.parent_family_public_id,
      versions: [...versions].sort((a, b) => b.version - a.version),
    }))
  }, [items])

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const result = await listOntologies({ layer, includeArchived })
      setItems(result.items)
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : t(`${K}.loadFailed`))
    } finally {
      setLoading(false)
    }
  }, [layer, includeArchived, t])

  useEffect(() => {
    void load()
  }, [load])

  const openCreate = async () => {
    form.resetFields()
    setCreateOpen(true)
    try {
      // Parent families come from the unfiltered list so a layer filter on the
      // page never hides platform/industry choices.
      const result = await listOntologies()
      const seen = new Map<string, { value: string; label: string }>()
      for (const item of result.items) {
        if (item.layer === 'customer' || seen.has(item.family_public_id)) continue
        seen.set(item.family_public_id, {
          value: item.family_public_id,
          label: `${item.name} (${t(`${K}.layer.${item.layer}`)})`,
        })
      }
      setParentOptions([...seen.values()])
    } catch {
      setParentOptions([])
    }
  }

  const submitCreate = async () => {
    const values = await form.validateFields().catch(() => null)
    if (values === null) return
    setCreating(true)
    try {
      await createOntology({
        name: values.name,
        ...(values.description ? { description: values.description } : {}),
        ...(values.parent_family_id ? { parent_family_id: values.parent_family_id } : {}),
      })
      message.success(t(`${K}.created`))
      setCreateOpen(false)
      await load()
    } catch (error) {
      if (error instanceof Error && error.message !== '') message.error(error.message)
      else message.error(t(`${K}.createFailed`))
    } finally {
      setCreating(false)
    }
  }

  const confirmDelete = async () => {
    if (deleteTarget === null) return
    setDeleting(true)
    try {
      await deleteOntology(deleteTarget.public_id)
      message.success(t(`${K}.deleted`))
      setDeleteTarget(null)
      await load()
    } catch (error) {
      message.error(error instanceof Error ? error.message : t(`${K}.deleteFailed`))
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className="v3-page v3-page--wide">
      <div className="v3-page-header">
        <div>
          <h1 className="text-xl font-semibold">{t(`${K}.title`)}</h1>
          <p className="v3-page-subtitle">{t(`${K}.subtitle`)}</p>
        </div>
        <Space className="v3-page-actions" wrap>
          <Segmented
            value={view}
            onChange={(value) => setView(value as 'list' | 'family')}
            options={[
              { value: 'list', label: t(`${K}.listView`) },
              { value: 'family', label: t(`${K}.familyView`) },
            ]}
            aria-label={t(`${K}.viewToggle`)}
          />
          <Select
            style={{ minWidth: 140 }}
            placeholder={t(`${K}.layerFilter`)}
            allowClear
            value={layer}
            onChange={(value) => setLayer(value)}
            options={[
              { value: 'platform', label: t(`${K}.layer.platform`) },
              { value: 'industry', label: t(`${K}.layer.industry`) },
              { value: 'customer', label: t(`${K}.layer.customer`) },
            ]}
            aria-label={t(`${K}.layerFilter`)}
          />
          <Checkbox
            checked={includeArchived}
            onChange={(event) => setIncludeArchived(event.target.checked)}
          >
            {t(`${K}.includeArchived`)}
          </Checkbox>
          <Button type="primary" onClick={() => void openCreate()}>
            {t(`${K}.create`)}
          </Button>
        </Space>
      </div>

      {loading ? (
        <PageState kind="loading" />
      ) : loadError !== null ? (
        <PageState kind="error" message={loadError} retryLabel={t(`${K}.retry`)} onRetry={() => void load()} />
      ) : items.length === 0 ? (
        <PageState kind="empty" title={t(`${K}.empty`)} />
      ) : view === 'family' ? (
        <Table<OntologyFamilyGroup>
          rowKey="family_public_id"
          dataSource={families}
          pagination={{ pageSize: 20, hideOnSinglePage: true }}
          expandable={{
            expandedRowRender: (group) => (
              <Table<OntologySummaryDto>
                rowKey="public_id"
                size="small"
                dataSource={group.versions}
                pagination={false}
                columns={[
                  { title: t(`${K}.version`), dataIndex: 'version' },
                  {
                    title: t(`${K}.statusLabel`),
                    dataIndex: 'status',
                    render: (value: OntologySummaryDto['status']) => (
                      <Tag color={value === 'published' ? 'green' : value === 'draft' ? 'blue' : 'default'}>
                        {t(`${K}.status.${value}`)}
                      </Tag>
                    ),
                  },
                  { title: t(`${K}.classCount`), dataIndex: 'class_count' },
                  { title: t(`${K}.relationCount`), dataIndex: 'relation_count' },
                  {
                    title: t(`${K}.actions`),
                    key: 'actions',
                    render: (_: unknown, row) => (
                      <Link to={`/admin/ontologies/${encodeURIComponent(row.public_id)}`}>
                        {t(`${K}.view`)}
                      </Link>
                    ),
                  },
                ]}
              />
            ),
          }}
          columns={[
            { title: t(`${K}.family`), dataIndex: 'name' },
            {
              title: t(`${K}.layerLabel`),
              dataIndex: 'layer',
              render: (value: OntologyLayerDto) => <Tag>{t(`${K}.layer.${value}`)}</Tag>,
            },
            {
              title: t(`${K}.parentFamily`),
              dataIndex: 'parent_family_public_id',
              render: (value: string | null) => value ?? '-',
            },
            {
              title: t(`${K}.versionCount`),
              key: 'versionCount',
              render: (_: unknown, group) => group.versions.length,
            },
          ]}
        />
      ) : (
        <Table<OntologySummaryDto>
          rowKey="public_id"
          dataSource={items}
          pagination={{ pageSize: 20, hideOnSinglePage: true }}
          columns={[
            {
              title: t(`${K}.name`),
              dataIndex: 'name',
              render: (value: string, row) => (
                <Link to={`/admin/ontologies/${encodeURIComponent(row.public_id)}`}>{value}</Link>
              ),
            },
            {
              title: t(`${K}.layerLabel`),
              dataIndex: 'layer',
              render: (value: OntologyLayerDto) => <Tag>{t(`${K}.layer.${value}`)}</Tag>,
            },
            { title: t(`${K}.version`), dataIndex: 'version' },
            {
              title: t(`${K}.statusLabel`),
              dataIndex: 'status',
              render: (value: OntologySummaryDto['status']) => (
                <Tag color={value === 'published' ? 'green' : value === 'draft' ? 'blue' : 'default'}>
                  {t(`${K}.status.${value}`)}
                </Tag>
              ),
            },
            { title: t(`${K}.classCount`), dataIndex: 'class_count' },
            { title: t(`${K}.relationCount`), dataIndex: 'relation_count' },
            {
              title: t(`${K}.actions`),
              key: 'actions',
              render: (_: unknown, row) => (
                <Space>
                  <Link to={`/admin/ontologies/${encodeURIComponent(row.public_id)}`}>{t(`${K}.view`)}</Link>
                  {row.layer === 'customer' && row.status === 'draft' && (
                    <Button size="small" danger onClick={() => setDeleteTarget(row)}>
                      {t(`${K}.delete`)}
                    </Button>
                  )}
                </Space>
              ),
            },
          ]}
        />
      )}

      <Modal
        title={t(`${K}.createTitle`)}
        open={createOpen}
        onCancel={() => setCreateOpen(false)}
        onOk={() => void submitCreate()}
        okText={t(`${K}.confirm`)}
        cancelText={t(`${K}.cancel`)}
        confirmLoading={creating}
        okButtonProps={{ disabled: creating }}
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <Form.Item
            name="name"
            label={t(`${K}.nameLabel`)}
            rules={[{ required: true, message: t(`${K}.nameRequired`) }]}
          >
            <Input maxLength={64} />
          </Form.Item>
          <Form.Item name="description" label={t(`${K}.descriptionLabel`)}>
            <Input.TextArea rows={3} maxLength={2000} />
          </Form.Item>
          <Form.Item name="parent_family_id" label={t(`${K}.parentFamilyLabel`)}>
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder={t(`${K}.parentFamilyPlaceholder`)}
              options={parentOptions}
            />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={t(`${K}.delete`)}
        open={deleteTarget !== null}
        onCancel={() => setDeleteTarget(null)}
        onOk={() => void confirmDelete()}
        okText={t(`${K}.confirm`)}
        cancelText={t(`${K}.cancel`)}
        okButtonProps={{ danger: true, disabled: deleting }}
        confirmLoading={deleting}
      >
        {t(`${K}.deleteConfirm`)}
      </Modal>
    </div>
  )
}
