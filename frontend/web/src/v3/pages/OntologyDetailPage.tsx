import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  Alert,
  App,
  Button,
  Checkbox,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd'
import { useTranslation } from 'react-i18next'
import {
  ontologyPropertyInputSchema,
  ontologyRuleDslSchema,
  type OntologyClassDto,
  type OntologyDetailDto,
  type OntologyImpactDto,
  type OntologyPropertyInputDto,
  type OntologyRelationDto,
  type OntologyRuleEntryDto,
  type OntologyRuleSeverityDto,
  type OntologyUpgradeBlocker,
  type OntologyValidateResponse,
} from '@corekg/contracts'
import {
  cloneOntologyDraft,
  createOntologyClass,
  createOntologyRelation,
  createOntologyRule,
  deleteOntology,
  deleteOntologyClass,
  deleteOntologyRelation,
  deleteOntologyRule,
  getOntology,
  patchOntology,
  patchOntologyClass,
  patchOntologyRelation,
  patchOntologyRule,
  publishOntology,
  validateOntology,
} from '@/api/v3/domains/ontology'
import { HttpError } from '@/api/v3/client'
import { PageState } from '../components/PageState'

const K = 'v3.admin.pages.ontologyDetail'
const L = 'v3.admin.pages.ontologies'

/** Error details carry the internal impact report (camelCase counts). */
interface ImpactDetails {
  blockers?: OntologyUpgradeBlocker[]
  affected?: { entityCount: number; relationCount: number; factCount: number; eventCount: number }
}

function impactDetailsOf(error: unknown): ImpactDetails | null {
  if (!(error instanceof HttpError)) return null
  const details = error.details as { impact?: ImpactDetails } | undefined
  return details?.impact ?? null
}

const propertiesSchema = ontologyPropertyInputSchema.array()

/** One version detail: metadata, effective items, validate/publish lifecycle. */
export function OntologyDetailPage() {
  const { id } = useParams<{ id: string }>()
  const publicId = id ?? ''
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const navigate = useNavigate()
  const [detail, setDetail] = useState<OntologyDetailDto | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [report, setReport] = useState<OntologyValidateResponse | null>(null)
  const [publishError, setPublishError] = useState<{ text: string; impact: ImpactDetails | null; issues: Array<{ message: string; path: string }> } | null>(null)
  const [publishOpen, setPublishOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [metaOpen, setMetaOpen] = useState(false)
  const [classTarget, setClassTarget] = useState<OntologyClassDto | 'new' | null>(null)
  const [relationTarget, setRelationTarget] = useState<OntologyRelationDto | 'new' | null>(null)
  const [ruleTarget, setRuleTarget] = useState<OntologyRuleEntryDto | 'new' | null>(null)
  const [deleteItem, setDeleteItem] = useState<{ kind: 'class' | 'relation' | 'rule'; id: number } | null>(null)
  const [metaForm] = Form.useForm<{ name: string; description?: string }>()
  const [classForm] = Form.useForm<{ name: string; description?: string; parent_key?: string; deprecated?: boolean; propertiesJson?: string }>()
  const [relationForm] = Form.useForm<{ name: string; subject_class_key?: string; object_class_key?: string; match_weight?: number; excludes_matching?: boolean }>()
  const [ruleForm] = Form.useForm<{ severity: OntologyRuleSeverityDto; ruleJson: string }>()

  const load = useCallback(async () => {
    if (publicId === '') return
    setLoading(true)
    setLoadError(null)
    try {
      setDetail(await getOntology(publicId))
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : t(`${K}.loadFailed`))
    } finally {
      setLoading(false)
    }
  }, [publicId, t])

  useEffect(() => {
    void load()
  }, [load])

  const editable = detail !== null && detail.layer === 'customer' && detail.status === 'draft'
  const canClone = detail !== null && (detail.status === 'published' || detail.status === 'archived')
  const classOptions = (detail?.classes ?? []).map((cls) => ({ value: cls.key, label: `${cls.key} (${cls.name})` }))

  // Class tree (task 2.6 ruling 3): DFS order by parent_key; a class whose
  // parent is absent from this version is a root. Depth drives indentation;
  // rows stay flat so property expansion keeps working.
  const { orderedClasses, classDepth } = useMemo(() => {
    const classes = detail?.classes ?? []
    const keys = new Set(classes.map((cls) => cls.key))
    const childrenOf = new Map<string | null, OntologyClassDto[]>()
    for (const cls of classes) {
      const parentKey = cls.parent_key !== null && keys.has(cls.parent_key) ? cls.parent_key : null
      const list = childrenOf.get(parentKey) ?? []
      list.push(cls)
      childrenOf.set(parentKey, list)
    }
    const ordered: OntologyClassDto[] = []
    const depth = new Map<number, number>()
    const visited = new Set<number>()
    const visit = (parentKey: string | null, level: number) => {
      for (const cls of childrenOf.get(parentKey) ?? []) {
        if (visited.has(cls.id)) continue
        visited.add(cls.id)
        ordered.push(cls)
        depth.set(cls.id, level)
        visit(cls.key, level + 1)
      }
    }
    visit(null, 0)
    return { orderedClasses: ordered, classDepth: depth }
  }, [detail])

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key)
    try {
      await fn()
    } finally {
      setBusy(null)
    }
  }

  const clone = () => run('clone', async () => {
    try {
      const draft = await cloneOntologyDraft(publicId)
      message.success(t(`${K}.cloned`))
      navigate(`/admin/ontologies/${encodeURIComponent(draft.public_id)}`)
    } catch (error) {
      message.error(error instanceof Error ? error.message : t(`${K}.cloneFailed`))
    }
  })

  const validate = () => run('validate', async () => {
    try {
      setReport(await validateOntology(publicId))
    } catch (error) {
      message.error(error instanceof Error ? error.message : t(`${K}.validateFailed`))
    }
  })

  const confirmPublish = async () => {
    setSaving(true)
    setPublishError(null)
    try {
      await publishOntology(publicId)
      message.success(t(`${K}.published`))
      setPublishOpen(false)
      await load()
    } catch (error) {
      setPublishOpen(false)
      if (error instanceof HttpError && error.code === 'ontology_breaking_change') {
        setPublishError({ text: t(`${K}.breakingChange`), impact: impactDetailsOf(error), issues: [] })
      } else if (error instanceof HttpError && error.status === 422) {
        const details = error.details as { errors?: Array<{ message: string; path: string }> } | undefined
        setPublishError({ text: t(`${K}.validationFailed`), impact: null, issues: details?.errors ?? [] })
      } else {
        setPublishError({
          text: error instanceof Error ? error.message : t(`${K}.publishFailed`),
          impact: null,
          issues: [],
        })
      }
    } finally {
      setSaving(false)
    }
  }

  const confirmDelete = async () => {
    setSaving(true)
    try {
      await deleteOntology(publicId)
      message.success(t(`${K}.deleted`))
      navigate('/admin/ontologies')
    } catch (error) {
      message.error(error instanceof Error ? error.message : t(`${K}.deleteFailed`))
    } finally {
      setSaving(false)
    }
  }

  const openMeta = () => {
    if (detail === null) return
    metaForm.setFieldsValue({ name: detail.name, description: detail.description })
    setMetaOpen(true)
  }

  const saveMeta = async () => {
    const values = await metaForm.validateFields().catch(() => null)
    if (values === null) return
    setSaving(true)
    try {
      await patchOntology(publicId, {
        name: values.name,
        ...(values.description === undefined ? {} : { description: values.description }),
      })
      message.success(t(`${K}.metaSaved`))
      setMetaOpen(false)
      await load()
    } catch (error) {
      message.error(error instanceof Error ? error.message : t(`${K}.metaSaveFailed`))
    } finally {
      setSaving(false)
    }
  }

  const openClass = (target: OntologyClassDto | 'new') => {
    classForm.resetFields()
    if (target !== 'new') {
      classForm.setFieldsValue({
        name: target.name,
        description: target.description,
        deprecated: target.deprecated,
        propertiesJson: JSON.stringify(
          target.properties.map((property) => ({
            name: property.name,
            key: property.key,
            type: property.type,
            required: property.required,
            enum_values: property.enum_values,
            is_identifier: property.is_identifier,
          })),
          null,
          2,
        ),
      })
    } else {
      classForm.setFieldsValue({ propertiesJson: '[]' })
    }
    setClassTarget(target)
  }

  const saveClass = async () => {
    const values = await classForm.validateFields().catch(() => null)
    if (values === null) return
    const properties = JSON.parse(values.propertiesJson ?? '[]') as OntologyPropertyInputDto[]
    setSaving(true)
    try {
      if (classTarget === 'new') {
        await createOntologyClass(publicId, {
          name: values.name,
          ...(values.description ? { description: values.description } : {}),
          ...(values.parent_key ? { parent_key: values.parent_key } : {}),
          ...(values.deprecated === undefined ? {} : { deprecated: values.deprecated }),
          properties,
        })
      } else if (classTarget !== null) {
        await patchOntologyClass(publicId, classTarget.id, {
          name: values.name,
          ...(values.description === undefined ? {} : { description: values.description }),
          ...(values.deprecated === undefined ? {} : { deprecated: values.deprecated }),
          properties,
        })
      }
      message.success(t(`${K}.saved`))
      setClassTarget(null)
      await load()
    } catch (error) {
      message.error(error instanceof Error ? error.message : t(`${K}.saveFailed`))
    } finally {
      setSaving(false)
    }
  }

  const openRelation = (target: OntologyRelationDto | 'new') => {
    relationForm.resetFields()
    if (target !== 'new') {
      relationForm.setFieldsValue({
        name: target.name,
        subject_class_key: target.subject_class_key ?? undefined,
        object_class_key: target.object_class_key ?? undefined,
        match_weight: target.match_weight,
        excludes_matching: target.excludes_matching,
      })
    } else {
      relationForm.setFieldsValue({ match_weight: 1, excludes_matching: false })
    }
    setRelationTarget(target)
  }

  const saveRelation = async () => {
    const values = await relationForm.validateFields().catch(() => null)
    if (values === null) return
    setSaving(true)
    try {
      if (relationTarget === 'new') {
        await createOntologyRelation(publicId, {
          name: values.name,
          ...(values.subject_class_key ? { subject_class_key: values.subject_class_key } : {}),
          ...(values.object_class_key ? { object_class_key: values.object_class_key } : {}),
          ...(values.match_weight === undefined ? {} : { match_weight: values.match_weight }),
          ...(values.excludes_matching === undefined ? {} : { excludes_matching: values.excludes_matching }),
        })
      } else if (relationTarget !== null) {
        await patchOntologyRelation(publicId, relationTarget.id, {
          name: values.name,
          ...(values.match_weight === undefined ? {} : { match_weight: values.match_weight }),
          ...(values.excludes_matching === undefined ? {} : { excludes_matching: values.excludes_matching }),
        })
      }
      message.success(t(`${K}.saved`))
      setRelationTarget(null)
      await load()
    } catch (error) {
      message.error(error instanceof Error ? error.message : t(`${K}.saveFailed`))
    } finally {
      setSaving(false)
    }
  }

  const openRule = (target: OntologyRuleEntryDto | 'new') => {
    ruleForm.resetFields()
    ruleForm.setFieldsValue(
      target === 'new'
        ? { severity: 'error', ruleJson: '' }
        : { severity: target.severity, ruleJson: JSON.stringify(target.rule, null, 2) },
    )
    setRuleTarget(target)
  }

  const saveRule = async () => {
    const values = await ruleForm.validateFields().catch(() => null)
    if (values === null) return
    const rule = JSON.parse(values.ruleJson) as OntologyRuleEntryDto['rule']
    setSaving(true)
    try {
      if (ruleTarget === 'new') {
        await createOntologyRule(publicId, { severity: values.severity, rule })
      } else if (ruleTarget !== null) {
        await patchOntologyRule(publicId, ruleTarget.id, { severity: values.severity, rule })
      }
      message.success(t(`${K}.saved`))
      setRuleTarget(null)
      await load()
    } catch (error) {
      message.error(error instanceof Error ? error.message : t(`${K}.saveFailed`))
    } finally {
      setSaving(false)
    }
  }

  const confirmDeleteItem = async () => {
    if (deleteItem === null) return
    setSaving(true)
    try {
      if (deleteItem.kind === 'class') await deleteOntologyClass(publicId, deleteItem.id)
      else if (deleteItem.kind === 'relation') await deleteOntologyRelation(publicId, deleteItem.id)
      else await deleteOntologyRule(publicId, deleteItem.id)
      message.success(t(`${K}.removed`))
      setDeleteItem(null)
      await load()
    } catch (error) {
      message.error(error instanceof Error ? error.message : t(`${K}.removeFailed`))
    } finally {
      setSaving(false)
    }
  }

  if (loading) return <PageState kind="loading" />
  if (loadError !== null) {
    return <PageState kind="error" message={loadError} retryLabel={t(`${K}.retry`)} onRetry={() => void load()} />
  }
  if (detail === null) return <PageState kind="empty" title={t(`${K}.notFound`)} />

  const sourceTag = (source: OntologyClassDto['source'], inherited: boolean) => (
    <Space size={4}>
      <Tag color={inherited ? 'default' : 'blue'}>{inherited ? t(`${K}.inherited`) : t(`${K}.local`)}</Tag>
      <Tag>{t(`${L}.layer.${source.layer}`)}</Tag>
    </Space>
  )

  const itemActions = (kind: 'class' | 'relation' | 'rule', row: { id: number }, inherited: boolean, onEdit: () => void) =>
    editable && !inherited ? (
      <Space>
        <Button size="small" onClick={onEdit}>{t(`${K}.edit`)}</Button>
        <Button size="small" danger onClick={() => setDeleteItem({ kind, id: row.id })}>
          {t(`${K}.delete`)}
        </Button>
      </Space>
    ) : null

  const blockerList = (blockers: OntologyUpgradeBlocker[]) => (
    <ul className="mt-1 flex flex-col gap-1">
      {blockers.map((blocker) => (
        <li key={`${blocker.kind}:${blocker.key}`}>
          {t(`${K}.blockerKind.${blocker.kind}`)}: {blocker.key} ×{blocker.count}
          {blocker.sample.length > 0 ? ` (${blocker.sample.join(', ')})` : ''}
        </li>
      ))}
    </ul>
  )

  return (
    <div className="v3-page v3-page--wide">
      <div className="v3-page-header">
        <Link to="/admin/ontologies">{t(`${K}.back`)}</Link>
        <h1 className="text-xl font-semibold">{detail.name}</h1>
        <Tag>{t(`${L}.layer.${detail.layer}`)}</Tag>
        <Tag>{t(`${L}.version`)} {detail.version}</Tag>
        <Tag color={detail.status === 'published' ? 'green' : detail.status === 'draft' ? 'blue' : 'default'}>
          {t(`${L}.status.${detail.status}`)}
        </Tag>
        <Space className="v3-page-actions" wrap>
          {canClone && (
            <Button loading={busy === 'clone'} disabled={busy !== null} onClick={() => void clone()}>
              {t(`${K}.clone`)}
            </Button>
          )}
          {editable && (
            <Button onClick={openMeta}>{t(`${K}.editMeta`)}</Button>
          )}
          <Button loading={busy === 'validate'} disabled={busy !== null} onClick={() => void validate()}>
            {t(`${K}.validate`)}
          </Button>
          {editable && (
            <>
              <Button danger onClick={() => setDeleteOpen(true)}>{t(`${K}.delete`)}</Button>
              <Button type="primary" onClick={() => setPublishOpen(true)}>{t(`${K}.publish`)}</Button>
            </>
          )}
        </Space>
      </div>

      <p className="v3-page-subtitle">
        {t(`${K}.family`)}: {detail.family.name} · {t(`${K}.parentFamily`)}: {detail.parent_family?.name ?? '-'}
      </p>
      {!editable && <Alert className="mb-2" type="info" showIcon message={t(`${K}.readOnlyHint`)} />}

      <Space className="mb-2" wrap>
        <Typography.Text strong>{t(`${K}.versionChain`)}:</Typography.Text>
        {detail.version_chain.map((entry) => (
          <Link
            key={entry.public_id}
            to={`/admin/ontologies/${encodeURIComponent(entry.public_id)}`}
            style={entry.public_id === detail.public_id ? { fontWeight: 600 } : undefined}
          >
            v{entry.version} ({t(`${L}.status.${entry.status}`)})
          </Link>
        ))}
      </Space>

      {report !== null && (
        <Alert
          className="mb-2"
          type={report.valid ? 'success' : 'error'}
          showIcon
          message={report.valid ? t(`${K}.valid`) : t(`${K}.validationFailed`)}
          description={
            <div className="flex flex-col gap-1">
              {report.errors.length > 0 && (
                <div>
                  <Typography.Text strong>{t(`${K}.errors`)}:</Typography.Text>
                  <ul>{report.errors.map((issue, index) => <li key={index}>{issue.path}: {issue.message}</li>)}</ul>
                </div>
              )}
              {report.warnings.length > 0 && (
                <div>
                  <Typography.Text strong>{t(`${K}.warnings`)}:</Typography.Text>
                  <ul>{report.warnings.map((issue, index) => <li key={index}>{issue.path}: {issue.message}</li>)}</ul>
                </div>
              )}
              {report.impact !== null && <ImpactSummary impact={report.impact} />}
            </div>
          }
        />
      )}

      {publishError !== null && (
        <Alert
          className="mb-2"
          type="error"
          showIcon
          closable
          message={publishError.text}
          description={
            <div className="flex flex-col gap-1">
              {publishError.issues.length > 0 && (
                <ul>{publishError.issues.map((issue, index) => <li key={index}>{issue.path}: {issue.message}</li>)}</ul>
              )}
              {publishError.impact?.blockers && publishError.impact.blockers.length > 0 && (
                <div>
                  <Typography.Text strong>{t(`${K}.blockers`)}:</Typography.Text>
                  {blockerList(publishError.impact.blockers)}
                </div>
              )}
              {publishError.impact?.affected && (
                <Typography.Text type="secondary">
                  {t(`${K}.affectedEntities`)}: {publishError.impact.affected.entityCount} ·{' '}
                  {t(`${K}.affectedRelations`)}: {publishError.impact.affected.relationCount} ·{' '}
                  {t(`${K}.affectedFacts`)}: {publishError.impact.affected.factCount} ·{' '}
                  {t(`${K}.affectedEvents`)}: {publishError.impact.affected.eventCount}
                </Typography.Text>
              )}
            </div>
          }
        />
      )}

      <Tabs
        items={[
          {
            key: 'classes',
            label: t(`${K}.classesTab`),
            children: (
              <div className="flex flex-col gap-2">
                {editable && (
                  <Space>
                    <Button onClick={() => openClass('new')}>{t(`${K}.newClass`)}</Button>
                  </Space>
                )}
                <Table<OntologyClassDto>
                  rowKey="id"
                  size="small"
                  dataSource={orderedClasses}
                  pagination={false}
                  locale={{ emptyText: t(`${K}.emptyClasses`) }}
                  expandable={{
                    expandedRowRender: (row) => (
                      <ul className="flex flex-col gap-1 text-small">
                        {row.properties.map((property) => (
                          <li key={property.id}>
                            {property.key} ({property.name}): {property.type}
                            {property.required ? ` · ${t('v3.namespace.pages.graph.common.required')}` : ''}
                            {property.is_identifier ? ' · id' : ''}
                          </li>
                        ))}
                      </ul>
                    ),
                    rowExpandable: (row) => row.properties.length > 0,
                  }}
                  columns={[
                    {
                      title: t(`${K}.key`),
                      dataIndex: 'key',
                      render: (value: string, row) => {
                        const depth = classDepth.get(row.id) ?? 0
                        return (
                          <span
                            className="inline-flex items-center gap-1"
                            style={{ paddingLeft: depth * 16 }}
                            data-depth={depth}
                          >
                            {depth > 0 && <span aria-hidden="true">└</span>}
                            <code>{value}</code>
                          </span>
                        )
                      },
                    },
                    { title: t(`${K}.name`), dataIndex: 'name' },
                    { title: t(`${K}.parentKey`), dataIndex: 'parent_key', render: (value: string | null) => value ?? '-' },
                    {
                      title: t(`${K}.deprecated`),
                      dataIndex: 'deprecated',
                      render: (value: boolean) => (value ? <Tag color="orange">{t(`${K}.deprecated`)}</Tag> : '-'),
                    },
                    {
                      title: t(`${K}.source`),
                      key: 'source',
                      render: (_: unknown, row) => sourceTag(row.source, row.inherited),
                    },
                    {
                      title: t(`${K}.actions`),
                      key: 'actions',
                      render: (_: unknown, row) => itemActions('class', row, row.inherited, () => openClass(row)),
                    },
                  ]}
                />
              </div>
            ),
          },
          {
            key: 'relations',
            label: t(`${K}.relationsTab`),
            children: (
              <div className="flex flex-col gap-2">
                {editable && (
                  <Space>
                    <Button onClick={() => openRelation('new')}>{t(`${K}.newRelation`)}</Button>
                  </Space>
                )}
                <Table<OntologyRelationDto>
                  rowKey="id"
                  size="small"
                  dataSource={detail.relations}
                  pagination={false}
                  locale={{ emptyText: t(`${K}.emptyRelations`) }}
                  columns={[
                    { title: t(`${K}.key`), dataIndex: 'key' },
                    { title: t(`${K}.name`), dataIndex: 'name' },
                    { title: t(`${K}.subjectClassKey`), dataIndex: 'subject_class_key', render: (value: string | null) => value ?? '-' },
                    { title: t(`${K}.objectClassKey`), dataIndex: 'object_class_key', render: (value: string | null) => value ?? '-' },
                    { title: t(`${K}.matchWeight`), dataIndex: 'match_weight' },
                    {
                      title: t(`${K}.source`),
                      key: 'source',
                      render: (_: unknown, row) => sourceTag(row.source, row.inherited),
                    },
                    {
                      title: t(`${K}.actions`),
                      key: 'actions',
                      render: (_: unknown, row) => itemActions('relation', row, row.inherited, () => openRelation(row)),
                    },
                  ]}
                />
              </div>
            ),
          },
          {
            key: 'rules',
            label: t(`${K}.rulesTab`),
            children: (
              <div className="flex flex-col gap-2">
                {editable && (
                  <Space>
                    <Button onClick={() => openRule('new')}>{t(`${K}.newRule`)}</Button>
                  </Space>
                )}
                <Table<OntologyRuleEntryDto>
                  rowKey="id"
                  size="small"
                  dataSource={detail.rules}
                  pagination={false}
                  locale={{ emptyText: t(`${K}.emptyRules`) }}
                  columns={[
                    { title: 'ID', dataIndex: 'id' },
                    {
                      title: t(`${K}.severityLabel`),
                      dataIndex: 'severity',
                      render: (value: OntologyRuleSeverityDto) => (
                        <Tag color={value === 'error' ? 'red' : 'orange'}>{t(`${K}.severity.${value}`)}</Tag>
                      ),
                    },
                    { title: t(`${K}.ruleTitle`), key: 'rule', render: (_: unknown, row) => <code>{row.rule.kind}</code> },
                    {
                      title: t(`${K}.source`),
                      key: 'source',
                      render: (_: unknown, row) => sourceTag(row.source, row.inherited),
                    },
                    {
                      title: t(`${K}.actions`),
                      key: 'actions',
                      render: (_: unknown, row) => itemActions('rule', row, row.inherited, () => openRule(row)),
                    },
                  ]}
                />
              </div>
            ),
          },
        ]}
      />

      <Modal
        title={t(`${K}.metaTitle`)}
        open={metaOpen}
        onCancel={() => setMetaOpen(false)}
        onOk={() => void saveMeta()}
        okText={t(`${K}.confirm`)}
        cancelText={t(`${K}.cancel`)}
        confirmLoading={saving}
        okButtonProps={{ disabled: saving }}
      >
        <Form form={metaForm} layout="vertical">
          <Form.Item name="name" label={t(`${K}.name`)} rules={[{ required: true, message: t(`${L}.nameRequired`) }]}>
            <Input maxLength={64} />
          </Form.Item>
          <Form.Item name="description" label={t(`${K}.description`)}>
            <Input.TextArea rows={3} maxLength={2000} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={t(`${K}.publishTitle`)}
        open={publishOpen}
        onCancel={() => setPublishOpen(false)}
        onOk={() => void confirmPublish()}
        okText={t(`${K}.confirm`)}
        cancelText={t(`${K}.cancel`)}
        confirmLoading={saving}
        okButtonProps={{ disabled: saving }}
      >
        {t(`${K}.publishConfirm`)}
      </Modal>

      <Modal
        title={t(`${K}.delete`)}
        open={deleteOpen}
        onCancel={() => setDeleteOpen(false)}
        onOk={() => void confirmDelete()}
        okText={t(`${K}.confirm`)}
        cancelText={t(`${K}.cancel`)}
        okButtonProps={{ danger: true, disabled: saving }}
        confirmLoading={saving}
      >
        {t(`${K}.deleteConfirm`)}
      </Modal>

      <Modal
        title={t(`${K}.delete`)}
        open={deleteItem !== null}
        onCancel={() => setDeleteItem(null)}
        onOk={() => void confirmDeleteItem()}
        okText={t(`${K}.confirm`)}
        cancelText={t(`${K}.cancel`)}
        okButtonProps={{ danger: true, disabled: saving }}
        confirmLoading={saving}
      >
        {t(`${K}.deleteItemConfirm`)}
      </Modal>

      <Modal
        title={t(`${K}.classTitle`)}
        open={classTarget !== null}
        onCancel={() => setClassTarget(null)}
        onOk={() => void saveClass()}
        okText={t(`${K}.confirm`)}
        cancelText={t(`${K}.cancel`)}
        confirmLoading={saving}
        okButtonProps={{ disabled: saving }}
        width={640}
        destroyOnHidden
      >
        <Form form={classForm} layout="vertical">
          <Form.Item name="name" label={t(`${K}.name`)} rules={[{ required: true, message: t(`${L}.nameRequired`) }]}>
            <Input maxLength={64} />
          </Form.Item>
          <Form.Item name="description" label={t(`${K}.description`)}>
            <Input.TextArea rows={2} maxLength={2000} />
          </Form.Item>
          {classTarget === 'new' && (
            <Form.Item name="parent_key" label={t(`${K}.parentKey`)}>
              <Select allowClear showSearch optionFilterProp="label" options={classOptions} />
            </Form.Item>
          )}
          <Form.Item name="deprecated" valuePropName="checked">
            <Checkbox>{t(`${K}.deprecated`)}</Checkbox>
          </Form.Item>
          <Form.Item
            name="propertiesJson"
            label={t(`${K}.propertiesJson`)}
            rules={[{
              validator: (_, value: string) => {
                try {
                  const parsed = propertiesSchema.safeParse(JSON.parse(value ?? '[]'))
                  return parsed.success
                    ? Promise.resolve()
                    : Promise.reject(new Error(t(`${K}.propertiesJsonInvalid`)))
                } catch {
                  return Promise.reject(new Error(t(`${K}.propertiesJsonInvalid`)))
                }
              },
            }]}
          >
            <Input.TextArea rows={6} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={t(`${K}.relationTitle`)}
        open={relationTarget !== null}
        onCancel={() => setRelationTarget(null)}
        onOk={() => void saveRelation()}
        okText={t(`${K}.confirm`)}
        cancelText={t(`${K}.cancel`)}
        confirmLoading={saving}
        okButtonProps={{ disabled: saving }}
        destroyOnHidden
      >
        <Form form={relationForm} layout="vertical">
          <Form.Item name="name" label={t(`${K}.name`)} rules={[{ required: true, message: t(`${L}.nameRequired`) }]}>
            <Input maxLength={64} />
          </Form.Item>
          {relationTarget === 'new' && (
            <>
              <Form.Item name="subject_class_key" label={t(`${K}.subjectClassKey`)}>
                <Select allowClear showSearch optionFilterProp="label" options={classOptions} />
              </Form.Item>
              <Form.Item name="object_class_key" label={t(`${K}.objectClassKey`)}>
                <Select allowClear showSearch optionFilterProp="label" options={classOptions} />
              </Form.Item>
            </>
          )}
          <Form.Item name="match_weight" label={t(`${K}.matchWeight`)}>
            <InputNumber min={0} max={10} step={0.1} />
          </Form.Item>
          <Form.Item name="excludes_matching" valuePropName="checked">
            <Checkbox>{t(`${K}.excludesMatching`)}</Checkbox>
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={t(`${K}.ruleTitle`)}
        open={ruleTarget !== null}
        onCancel={() => setRuleTarget(null)}
        onOk={() => void saveRule()}
        okText={t(`${K}.confirm`)}
        cancelText={t(`${K}.cancel`)}
        confirmLoading={saving}
        okButtonProps={{ disabled: saving }}
        width={640}
        destroyOnHidden
      >
        <Form form={ruleForm} layout="vertical">
          <Form.Item name="severity" label={t(`${K}.severityLabel`)}>
            <Select
              options={[
                { value: 'error', label: t(`${K}.severity.error`) },
                { value: 'warning', label: t(`${K}.severity.warning`) },
              ]}
            />
          </Form.Item>
          <Form.Item
            name="ruleJson"
            label={t(`${K}.ruleJson`)}
            rules={[{
              validator: (_, value: string) => {
                let parsed: unknown
                try {
                  parsed = JSON.parse(value ?? '')
                } catch {
                  return Promise.reject(new Error(t(`${K}.ruleJsonInvalid`)))
                }
                return ontologyRuleDslSchema.safeParse(parsed).success
                  ? Promise.resolve()
                  : Promise.reject(new Error(t(`${K}.ruleJsonSchemaInvalid`)))
              },
            }]}
          >
            <Input.TextArea rows={8} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  )
}

/** Wire-shaped impact summary (validate response). */
function ImpactSummary({ impact }: { impact: OntologyImpactDto }) {
  const { t } = useTranslation('pages')
  return (
    <Typography.Text type="secondary">
      {t(`${K}.impact`)} — {t(`${K}.affectedEntities`)}: {impact.affected.entity_count} ·{' '}
      {t(`${K}.affectedRelations`)}: {impact.affected.relation_count} ·{' '}
      {t(`${K}.affectedFacts`)}: {impact.affected.fact_count} ·{' '}
      {t(`${K}.affectedEvents`)}: {impact.affected.event_count}
      {impact.blockers.length > 0 && (
        <ul>
          {impact.blockers.map((blocker) => (
            <li key={`${blocker.kind}:${blocker.key}`}>
              {t(`${K}.blockerKind.${blocker.kind}`)}: {blocker.key} ×{blocker.count}
              {blocker.sample.length > 0 ? ` (${blocker.sample.join(', ')})` : ''}
            </li>
          ))}
        </ul>
      )}
    </Typography.Text>
  )
}
