import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import {
  Alert,
  App,
  Button,
  Card,
  Drawer,
  Empty,
  Input,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from 'antd'
import type { TableProps } from 'antd'
import { ArrowDownOutlined, ArrowUpOutlined, DeleteOutlined } from '@ant-design/icons'
import type {
  NamespacePluginResponse,
  PluginConfigSchema,
  WorkflowProfilePurpose,
  WorkflowProfileResponse,
  WorkflowRunDetailResponse,
  WorkflowRunStatus,
  WorkflowRunSummaryResponse,
  WorkflowStage,
  WorkflowStepArtifact,
  WorkflowStepAttempt,
  WorkflowStepAttemptStatus,
  WorkflowStepResponse,
  WorkflowStepStatus,
} from '@corekg/contracts'
import { useTranslation } from 'react-i18next'
import { PageState } from '../../components/PageState'
import { SchemaForm } from '../../components/SchemaForm'
import { initialSchemaValue, validateSchemaValue } from '../../components/schemaFormUtils'
import { color, radius, space } from '../../design/tokens'
import { useNamespacePluginsStore } from '../../namespace/plugins'
import { useNamespaceStore } from '../../namespace/store'
import { getPluginCatalogEntry } from '../../plugins/catalog'
import {
  activateWorkflow,
  createWorkflow,
  createWorkflowVersion,
  getPipelineRun,
  listPipelineRuns,
  listWorkflows,
} from '@/api/v3/domains/workflows'

const PAGE_SIZE = 20
const MAX_STAGES = 20
const EMPTY_SCHEMA: PluginConfigSchema = {
  type: 'object',
  properties: {},
  additionalProperties: false,
}

type ContentKind = 'text' | 'excel'
type StageKind = WorkflowStage['kind']

interface StageRow {
  kind: StageKind
  plugin: string
  config: Record<string, unknown>
}

const STAGE_KINDS: StageKind[] = ['parser', 'transform', 'index', 'publisher']
const PURPOSES: WorkflowProfilePurpose[] = ['document_ingestion', 'document_parsing', 'custom']

const RUN_STATUSES: WorkflowRunStatus[] = [
  'running',
  'succeeded',
  'blocked',
  'failed',
  'canceled',
]

const RUN_STATUS_COLORS: Record<WorkflowRunStatus, string> = {
  running: 'blue',
  succeeded: 'green',
  blocked: 'orange',
  failed: 'red',
  canceled: 'default',
}

const STEP_STATUS_COLORS: Record<WorkflowStepStatus, string> = {
  pending: 'default',
  running: 'blue',
  succeeded: 'green',
  skipped: 'default',
  failed: 'red',
  blocked: 'orange',
}

const ATTEMPT_STATUS_COLORS: Record<WorkflowStepAttemptStatus, string> = {
  running: 'blue',
  succeeded: 'green',
  failed: 'red',
  timed_out: 'orange',
}

function reasonOf(caught: unknown, fallback: string): string {
  return caught instanceof Error && caught.message !== '' ? caught.message : fallback
}

function pluginKeyOf(plugin: string): string {
  const index = plugin.indexOf('@')
  return index === -1 ? plugin : plugin.slice(0, index)
}

export function WorkflowsPage(): ReactNode {
  const { id = '' } = useParams<{ id: string }>()
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [searchParams, setSearchParams] = useSearchParams()
  const tab = searchParams.get('tab') === 'runs' ? 'runs' : 'profiles'

  const namespace = useNamespaceStore((state) =>
    state.namespaces.find((item) => item.id === id),
  )
  const isAdmin = namespace?.is_admin === true
  const pluginEntry = useNamespacePluginsStore((state) => state.entries[id])
  const loadPlugins = useNamespacePluginsStore((state) => state.load)
  const reloadPlugins = useNamespacePluginsStore((state) => state.reload)

  const [profiles, setProfiles] = useState<WorkflowProfileResponse[]>([])
  const [profilesLoading, setProfilesLoading] = useState(false)
  const [profilesError, setProfilesError] = useState<string | null>(null)
  const [profilesReloadToken, setProfilesReloadToken] = useState(0)
  const [actionPending, setActionPending] = useState<string | null>(null)

  const [statusFilter, setStatusFilter] = useState<WorkflowRunStatus | undefined>(undefined)
  const [runs, setRuns] = useState<WorkflowRunSummaryResponse[]>([])
  const [runsLoading, setRunsLoading] = useState(false)
  const [runsError, setRunsError] = useState<string | null>(null)
  const [runsReloadToken, setRunsReloadToken] = useState(0)
  const [pageVisible, setPageVisible] = useState(
    () => typeof document === 'undefined' || document.visibilityState !== 'hidden',
  )

  const [editorOpen, setEditorOpen] = useState(false)
  const [editorMode, setEditorMode] = useState<'create' | 'edit'>('create')
  const [baseProfile, setBaseProfile] = useState<WorkflowProfileResponse | null>(null)
  const [editorName, setEditorName] = useState('')
  const [editorContentKind, setEditorContentKind] = useState<ContentKind>('text')
  const [editorPurpose, setEditorPurpose] = useState<WorkflowProfilePurpose>('document_ingestion')
  const [editorStages, setEditorStages] = useState<StageRow[]>([])
  const [editorErrors, setEditorErrors] = useState<string[]>([])
  const [stageConfigErrors, setStageConfigErrors] = useState<
    Record<number, Record<string, string>>
  >({})
  const [editorSubmitError, setEditorSubmitError] = useState<string | null>(null)
  const [editorSaving, setEditorSaving] = useState(false)
  const [addMenuOpen, setAddMenuOpen] = useState(false)

  const [detailId, setDetailId] = useState<string | null>(null)
  const [runDetail, setRunDetail] = useState<WorkflowRunDetailResponse | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [detailReloadToken, setDetailReloadToken] = useState(0)

  const groups = useMemo(() => {
    const byName = new Map<string, WorkflowProfileResponse[]>()
    for (const item of profiles) {
      const list = byName.get(item.name) ?? []
      list.push(item)
      byName.set(item.name, list)
    }
    return Array.from(byName.entries()).map(([name, items]) => ({
      name,
      items: [...items].sort((a, b) => b.version - a.version),
    }))
  }, [profiles])

  useEffect(() => {
    if (id === '') return
    if (pluginEntry === undefined || (!pluginEntry.loaded && !pluginEntry.loading)) {
      void loadPlugins(id)
    }
  }, [id, pluginEntry, loadPlugins])

  useEffect(() => {
    if (id === '' || tab !== 'profiles') return
    let cancelled = false
    setProfilesLoading(true)
    setProfilesError(null)
    listWorkflows(id)
      .then((res) => {
        if (!cancelled) setProfiles(res.items)
      })
      .catch((caught: unknown) => {
        if (!cancelled) setProfilesError(reasonOf(caught, ''))
      })
      .finally(() => {
        if (!cancelled) setProfilesLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [id, tab, profilesReloadToken])

  useEffect(() => {
    if (id === '' || tab !== 'runs') return
    let cancelled = false
    setRunsLoading(true)
    setRunsError(null)
    listPipelineRuns(id, { status: statusFilter, limit: PAGE_SIZE, offset: 0 })
      .then((res) => {
        if (!cancelled) setRuns(res.items)
      })
      .catch((caught: unknown) => {
        if (!cancelled) setRunsError(reasonOf(caught, ''))
      })
      .finally(() => {
        if (!cancelled) setRunsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [id, tab, statusFilter, runsReloadToken])

  useEffect(() => {
    if (typeof document === 'undefined') return
    const onVisibilityChange = () => {
      setPageVisible(document.visibilityState !== 'hidden')
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [])

  const hasRunning = runs.some((run) => run.status === 'running')
  useEffect(() => {
    if (id === '' || tab !== 'runs' || !hasRunning || !pageVisible) return
    const timer = window.setInterval(() => {
      setRunsReloadToken((value) => value + 1)
    }, 5000)
    return () => {
      window.clearInterval(timer)
    }
  }, [id, tab, hasRunning, pageVisible])

  useEffect(() => {
    if (id === '' || detailId === null) return
    let cancelled = false
    setDetailLoading(true)
    setDetailError(null)
    getPipelineRun(id, detailId)
      .then((res) => {
        if (!cancelled) setRunDetail(res)
      })
      .catch((caught: unknown) => {
        if (!cancelled) setDetailError(reasonOf(caught, ''))
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [id, detailId, detailReloadToken])

  if (id === '') return <PageState kind="loading" />

  // The page renders without waiting on the plugin list; a plugin load failure only
  // affects the stage picker inside the editor, not the profiles/runs views.
  const pluginItems = pluginEntry?.items ?? []
  const canWrite = isAdmin

  const pluginLabel = (key: string): string => {
    const entry = getPluginCatalogEntry(key)
    return entry === undefined ? key : t(entry.nameKey)
  }

  const schemaForPlugin = (pluginRef: string): PluginConfigSchema => {
    const item = pluginItems.find((candidate) => candidate.key === pluginKeyOf(pluginRef))
    return item?.config_schema ?? EMPTY_SCHEMA
  }

  const contentKindLabel = (kind: ContentKind): string =>
    kind === 'excel'
      ? t('v3.namespace.pages.workflows.contentKindExcel')
      : t('v3.namespace.pages.workflows.contentKindText')

  const stageKindLabel = (kind: StageKind | WorkflowStepResponse['kind']): string => {
    switch (kind) {
      case 'parser':
        return t('v3.namespace.pages.workflows.stageKind.parser')
      case 'transform':
        return t('v3.namespace.pages.workflows.stageKind.transform')
      case 'index':
        return t('v3.namespace.pages.workflows.stageKind.index')
      case 'publisher':
        return t('v3.namespace.pages.workflows.stageKind.publisher')
      case 'source':
        return t('v3.namespace.pages.workflows.stageKind.source')
      case 'capability':
        return t('v3.namespace.pages.workflows.stageKind.capability')
      case 'retriever':
        return t('v3.namespace.pages.workflows.stageKind.retriever')
      default:
        return kind
    }
  }

  const runStatusLabel = (status: WorkflowRunStatus): string => {
    switch (status) {
      case 'running':
        return t('v3.namespace.pages.workflows.runs.status.running')
      case 'succeeded':
        return t('v3.namespace.pages.workflows.runs.status.succeeded')
      case 'blocked':
        return t('v3.namespace.pages.workflows.runs.status.blocked')
      case 'failed':
        return t('v3.namespace.pages.workflows.runs.status.failed')
      case 'canceled':
        return t('v3.namespace.pages.workflows.runs.status.canceled')
    }
  }

  const stepStatusLabel = (status: WorkflowStepStatus): string => {
    switch (status) {
      case 'pending':
        return t('v3.namespace.pages.workflows.runs.stepStatus.pending')
      case 'running':
        return t('v3.namespace.pages.workflows.runs.stepStatus.running')
      case 'succeeded':
        return t('v3.namespace.pages.workflows.runs.stepStatus.succeeded')
      case 'skipped':
        return t('v3.namespace.pages.workflows.runs.stepStatus.skipped')
      case 'failed':
        return t('v3.namespace.pages.workflows.runs.stepStatus.failed')
      case 'blocked':
        return t('v3.namespace.pages.workflows.runs.stepStatus.blocked')
    }
  }

  const purposeLabel = (purpose: WorkflowProfilePurpose): string =>
    t(`v3.namespace.pages.workflows.purposeLabel.${purpose}`)

  const purposeHint = (purpose: WorkflowProfilePurpose): string =>
    t(`v3.namespace.pages.workflows.purposeHint.${purpose}`)

  const attemptStatusLabel = (status: WorkflowStepAttemptStatus): string => {
    switch (status) {
      case 'running':
        return t('v3.namespace.pages.workflows.runs.attemptStatus.running')
      case 'succeeded':
        return t('v3.namespace.pages.workflows.runs.attemptStatus.succeeded')
      case 'failed':
        return t('v3.namespace.pages.workflows.runs.attemptStatus.failed')
      case 'timed_out':
        return t('v3.namespace.pages.workflows.runs.attemptStatus.timedOut')
    }
  }

  const formatDuration = (ms: number): string =>
    ms < 1000
      ? t('v3.namespace.pages.workflows.runs.durationMs', { value: ms })
      : t('v3.namespace.pages.workflows.runs.durationSeconds', {
          value: (ms / 1000).toFixed(2),
        })

  const cardinalityLabel = (cardinality: WorkflowStepArtifact['cardinality']): string =>
    cardinality === 'many'
      ? t('v3.namespace.pages.workflows.runs.cardinalityMany')
      : t('v3.namespace.pages.workflows.runs.cardinalityOne')

  const switchTab = (next: string) => {
    if (next === 'runs') {
      setSearchParams({ tab: 'runs' })
    } else {
      setSearchParams({})
    }
  }

  const openCreate = () => {
    setEditorMode('create')
    setBaseProfile(null)
    setEditorName('')
    setEditorContentKind('text')
    setEditorPurpose('document_ingestion')
    setEditorStages([])
    setEditorErrors([])
    setStageConfigErrors({})
    setEditorSubmitError(null)
    setAddMenuOpen(false)
    setEditorOpen(true)
  }

  const openEdit = (item: WorkflowProfileResponse) => {
    setEditorMode('edit')
    setBaseProfile(item)
    setEditorName(item.name)
    setEditorContentKind(item.content_kind)
    setEditorPurpose(item.purpose)
    setEditorStages(
      item.stages.map((stage) => ({
        kind: stage.kind,
        plugin: stage.plugin,
        config: { ...stage.config },
      })),
    )
    setEditorErrors([])
    setStageConfigErrors({})
    setEditorSubmitError(null)
    setAddMenuOpen(false)
    setEditorOpen(true)
  }

  const closeEditor = () => {
    setEditorOpen(false)
    setAddMenuOpen(false)
  }

  // Stage candidates come from plugins declaring stage === true, regardless of enabled.
  const stagePlugins = (kind: StageKind): NamespacePluginResponse[] =>
    pluginItems.filter((item) => item.stage && item.kinds.includes(kind))

  const addStage = (kind: StageKind, item: NamespacePluginResponse) => {
    setEditorStages((current) => [
      ...current,
      {
        kind,
        plugin: `${item.key}@${item.version}`,
        config: initialSchemaValue(item.config_schema),
      },
    ])
    setAddMenuOpen(false)
    setEditorErrors([])
  }

  const moveStage = (index: number, delta: number) => {
    setEditorStages((current) => {
      const target = index + delta
      if (target < 0 || target >= current.length) return current
      const next = [...current]
      const [moved] = next.splice(index, 1)
      if (moved === undefined) return current
      next.splice(target, 0, moved)
      return next
    })
    setStageConfigErrors({})
    setEditorErrors([])
  }

  const removeStage = (index: number) => {
    setEditorStages((current) => current.filter((_stage, position) => position !== index))
    setStageConfigErrors({})
    setEditorErrors([])
  }

  const updateStage = (index: number, patch: Partial<StageRow>) => {
    setEditorStages((current) =>
      current.map((stage, position) =>
        position === index ? { ...stage, ...patch } : stage,
      ),
    )
    setStageConfigErrors({})
    setEditorErrors([])
  }

  const validateEditor = (): boolean => {
    const errors: string[] = []
    const name = editorName.trim()
    if (name === '') {
      errors.push(t('v3.namespace.pages.workflows.editor.nameRequired'))
    } else if (name.length > 128) {
      errors.push(t('v3.namespace.pages.workflows.editor.nameTooLong'))
    }
    // Stage order/count/duplicate rules are validated server-side against artifact
    // contracts and purpose; the client only enforces the 1..20 bound and config schema.
    if (editorStages.length === 0) {
      errors.push(t('v3.namespace.pages.workflows.editor.stagesRequired'))
    } else if (editorStages.length > MAX_STAGES) {
      errors.push(t('v3.namespace.pages.workflows.editor.stagesMax', { max: MAX_STAGES }))
    }
    const configErrors: Record<number, Record<string, string>> = {}
    editorStages.forEach((stage, index) => {
      const fieldErrors = validateSchemaValue(schemaForPlugin(stage.plugin), stage.config)
      if (Object.keys(fieldErrors).length > 0) configErrors[index] = fieldErrors
    })
    setEditorErrors(errors)
    setStageConfigErrors(configErrors)
    return errors.length === 0 && Object.keys(configErrors).length === 0
  }

  const saveEditor = async () => {
    setEditorSubmitError(null)
    if (!validateEditor()) return
    setEditorSaving(true)
    try {
      const stages = editorStages.map((stage) => ({
        kind: stage.kind,
        plugin: stage.plugin,
        config: stage.config,
      }))
      if (editorMode === 'edit' && baseProfile !== null) {
        await createWorkflowVersion(
          id,
          baseProfile.id,
          stages,
          editorPurpose === baseProfile.purpose ? undefined : editorPurpose,
        )
      } else {
        await createWorkflow({
          namespace_id: id,
          name: editorName.trim(),
          content_kind: editorContentKind,
          purpose: editorPurpose,
          stages,
        })
      }
      message.success(t('v3.namespace.pages.workflows.saved'))
      setEditorOpen(false)
      setAddMenuOpen(false)
      setProfilesReloadToken((value) => value + 1)
    } catch (caught) {
      setEditorSubmitError(
        t('v3.namespace.pages.workflows.saveFailed', {
          reason: reasonOf(caught, ''),
        }),
      )
    } finally {
      setEditorSaving(false)
    }
  }

  const handleActivate = async (item: WorkflowProfileResponse) => {
    setActionPending(item.id)
    try {
      await activateWorkflow(id, item.id)
      message.success(
        t('v3.namespace.pages.workflows.activated', {
          name: item.name,
          version: item.version,
        }),
      )
      setProfilesReloadToken((value) => value + 1)
    } catch (caught) {
      message.error(
        t('v3.namespace.pages.workflows.activateFailed', {
          reason: reasonOf(caught, ''),
        }),
      )
    } finally {
      setActionPending(null)
    }
  }

  const openRun = (run: WorkflowRunSummaryResponse) => {
    setRunDetail(null)
    setDetailError(null)
    setDetailId(run.id)
  }

  const closeRun = () => {
    setDetailId(null)
    setRunDetail(null)
    setDetailError(null)
  }

  const renderProfiles = (): ReactNode => {
    if (profilesError !== null) {
      return (
        <PageState
          kind="error"
          message={
            profilesError === ''
              ? t('v3.namespace.pages.workflows.loadFailed')
              : t('v3.namespace.pages.workflows.loadFailedWithReason', {
                  reason: profilesError,
                })
          }
          onRetry={() => setProfilesReloadToken((value) => value + 1)}
        />
      )
    }
    if (profilesLoading && profiles.length === 0) {
      return <PageState kind="loading" rows={4} />
    }
    if (groups.length === 0) {
      return (
        <PageState
          kind="empty"
          title={t('v3.namespace.pages.workflows.empty')}
          action={
            <Space direction="vertical" align="center">
              <Typography.Text type="secondary">
                {t('v3.namespace.pages.workflows.emptyHint')}
              </Typography.Text>
              {canWrite && (
                <Button type="primary" onClick={openCreate}>
                  {t('v3.namespace.pages.workflows.create')}
                </Button>
              )}
            </Space>
          }
        />
      )
    }
    return (
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        {groups.map((group) => {
          const active = group.items.find((item) => item.is_default)
          return (
            <Card key={group.name} title={group.name}>
              <Space direction="vertical" size="middle" style={{ width: '100%' }}>
                <Space wrap>
                  <Tag>{contentKindLabel(group.items[0]?.content_kind ?? 'text')}</Tag>
                  {active !== undefined && (
                    <Tag color="green">{t('v3.namespace.pages.workflows.current')}</Tag>
                  )}
                </Space>
                {group.items.map((item) => (
                  <div
                    key={item.id}
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: space.sm,
                      padding: space.sm,
                      border: `1px solid ${color.border}`,
                      borderRadius: radius.control,
                    }}
                  >
                    <Space wrap align="center">
                      <span className="workflow-version">v{item.version}</span>
                      {item.is_default && (
                        <Tag color="green">
                          {t('v3.namespace.pages.workflows.current')}
                        </Tag>
                      )}
                      <Typography.Text type="secondary">
                        {contentKindLabel(item.content_kind)}
                      </Typography.Text>
                      <Tag>{purposeLabel(item.purpose)}</Tag>
                      <Space size={space.xs} wrap>
                        {item.stages.map((stage, index) => (
                          <span key={`${stage.kind}-${stage.plugin}-${index}`}>
                            {index > 0 ? ' → ' : ''}
                            {stageKindLabel(stage.kind)}：{pluginLabel(pluginKeyOf(stage.plugin))}{' '}
                            {stage.plugin}
                          </span>
                        ))}
                      </Space>
                    </Space>
                    {canWrite && (
                      <Space wrap>
                        <Button size="small" onClick={() => openEdit(item)}>
                          {t('v3.namespace.pages.workflows.editAsNewVersion')}
                        </Button>
                        {!item.is_default && (
                          <Button
                            size="small"
                            type="primary"
                            loading={actionPending === item.id}
                            onClick={() => void handleActivate(item)}
                          >
                            {t('v3.namespace.pages.workflows.activate')}
                          </Button>
                        )}
                      </Space>
                    )}
                  </div>
                ))}
              </Space>
            </Card>
          )
        })}
      </Space>
    )
  }

  const runColumns: TableProps<WorkflowRunSummaryResponse>['columns'] = [
    {
      title: t('v3.namespace.pages.workflows.runs.columns.document'),
      dataIndex: 'document_title',
      key: 'document_title',
      render: (_value, row) => (
        <Link to={`/namespaces/${encodeURIComponent(id)}/docs?doc=${encodeURIComponent(row.document_id)}`}>
          {row.document_title === '' ? row.document_id : row.document_title}
        </Link>
      ),
    },
    {
      title: t('v3.namespace.pages.workflows.runs.columns.profile'),
      key: 'profile',
      render: (_value, row) => `${row.profile_name} v${row.profile_version}`,
    },
    {
      title: t('v3.namespace.pages.workflows.runs.columns.status'),
      dataIndex: 'status',
      key: 'status',
      render: (value: WorkflowRunStatus) => (
        <Tag color={RUN_STATUS_COLORS[value]}>{runStatusLabel(value)}</Tag>
      ),
    },
    {
      title: t('v3.namespace.pages.workflows.runs.columns.currentStep'),
      dataIndex: 'current_step',
      key: 'current_step',
    },
    {
      title: t('v3.namespace.pages.workflows.runs.columns.startedAt'),
      dataIndex: 'started_at',
      key: 'started_at',
      render: (value: string | null) => (value === null ? '—' : value),
    },
    {
      title: t('v3.namespace.pages.workflows.runs.columns.finishedAt'),
      dataIndex: 'finished_at',
      key: 'finished_at',
      render: (value: string | null) => (value === null ? '—' : value),
    },
    {
      title: t('v3.namespace.pages.workflows.runs.columns.error'),
      dataIndex: 'error',
      key: 'error',
      render: (value: string) =>
        value === '' ? (
          '—'
        ) : (
          <Typography.Text type="danger">{value}</Typography.Text>
        ),
    },
    {
      title: t('v3.namespace.pages.workflows.runs.columns.actions'),
      key: 'actions',
      render: (_value, row) => (
        <Button size="small" onClick={() => openRun(row)}>
          {t('v3.namespace.pages.workflows.runs.view')}
        </Button>
      ),
    },
  ]

  const renderRuns = (): ReactNode => {
    return (
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        <Space wrap>
          <Select
            aria-label={t('v3.namespace.pages.workflows.runs.statusFilter')}
            value={statusFilter ?? 'all'}
            style={{ minWidth: 160 }}
            options={[
              { value: 'all', label: t('v3.namespace.pages.workflows.runs.all') },
              ...RUN_STATUSES.map((status) => ({
                value: status,
                label: runStatusLabel(status),
              })),
            ]}
            onChange={(value: string) =>
              setStatusFilter(value === 'all' ? undefined : (value as WorkflowRunStatus))
            }
          />
          <Button
            loading={runsLoading}
            onClick={() => setRunsReloadToken((value) => value + 1)}
          >
            {t('v3.namespace.pages.workflows.runs.refresh')}
          </Button>
        </Space>
        {runsError !== null ? (
          <PageState
            kind="error"
            message={
              runsError === ''
                ? t('v3.namespace.pages.workflows.runs.loadFailed')
                : t('v3.namespace.pages.workflows.runs.loadFailedWithReason', {
                    reason: runsError,
                  })
            }
            onRetry={() => setRunsReloadToken((value) => value + 1)}
          />
        ) : runsLoading && runs.length === 0 ? (
          <PageState kind="loading" rows={4} />
        ) : runs.length === 0 ? (
          <Empty
            description={
              <Space direction="vertical" size={space.xs}>
                <span>{t('v3.namespace.pages.workflows.runs.empty')}</span>
                <Typography.Text type="secondary">
                  {t('v3.namespace.pages.workflows.runs.emptyHint')}
                </Typography.Text>
              </Space>
            }
          />
        ) : (
          <Table<WorkflowRunSummaryResponse>
            rowKey="id"
            size="middle"
            loading={runsLoading}
            columns={runColumns}
            dataSource={runs}
            pagination={false}
            scroll={{ x: 'max-content' }}
          />
        )}
      </Space>
    )
  }

  const renderArtifacts = (label: string, artifacts: WorkflowStepArtifact[]): ReactNode => (
    <details open>
      <summary>{label}</summary>
      {artifacts.length === 0 ? (
        <Typography.Text type="secondary">
          {t('v3.namespace.pages.workflows.runs.artifactsEmpty')}
        </Typography.Text>
      ) : (
        <Space direction="vertical" size={space.xs} style={{ width: '100%' }}>
          {artifacts.map((artifact) => (
            <div
              key={artifact.key}
              style={{
                padding: space.sm,
                border: `1px solid ${color.border}`,
                borderRadius: radius.control,
                display: 'flex',
                flexDirection: 'column',
                gap: space.xs,
              }}
            >
              <Space wrap align="center">
                <Typography.Text strong>{artifact.key}</Typography.Text>
                <Tag>{artifact.type}</Tag>
                <Typography.Text type="secondary">
                  {t('v3.namespace.pages.workflows.runs.artifactSchemaVersion')}{' '}
                  {artifact.schema_version} · {cardinalityLabel(artifact.cardinality)}
                </Typography.Text>
              </Space>
              <details>
                <summary>{t('v3.namespace.pages.workflows.runs.artifactValue')}</summary>
                <pre style={{ margin: 0, overflowX: 'auto' }}>
                  {JSON.stringify(artifact.value, null, 2)}
                </pre>
              </details>
            </div>
          ))}
        </Space>
      )}
    </details>
  )

  const renderRunDetail = (): ReactNode => {
    if (detailLoading && runDetail === null) {
      return <PageState kind="loading" rows={4} />
    }
    if (detailError !== null) {
      return (
        <PageState
          kind="error"
          message={
            detailError === ''
              ? t('v3.namespace.pages.workflows.runs.detailLoadFailed')
              : t('v3.namespace.pages.workflows.runs.detailLoadFailedWithReason', {
                  reason: detailError,
                })
          }
          onRetry={() => setDetailReloadToken((value) => value + 1)}
        />
      )
    }
    if (runDetail === null) return <PageState kind="loading" rows={4} />
    return (
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        <Space direction="vertical" size={space.xs}>
          <Space wrap>
            <Typography.Text strong>
              {t('v3.namespace.pages.workflows.runs.summary.document')}：
              {runDetail.document_title === ''
                ? runDetail.document_id
                : runDetail.document_title}
            </Typography.Text>
            <Tag color={RUN_STATUS_COLORS[runDetail.status]}>
              {runStatusLabel(runDetail.status)}
            </Tag>
          </Space>
          <Typography.Text type="secondary">
            {t('v3.namespace.pages.workflows.runs.summary.profile')}：
            {runDetail.profile_name} v{runDetail.profile_version}
          </Typography.Text>
          <Typography.Text type="secondary">
            {t('v3.namespace.pages.workflows.runs.summary.currentStep')}：
            {runDetail.current_step}
          </Typography.Text>
          <Typography.Text type="secondary">
            {t('v3.namespace.pages.workflows.runs.summary.startedAt')}：
            {runDetail.started_at ?? '—'} ·{' '}
            {t('v3.namespace.pages.workflows.runs.summary.finishedAt')}：
            {runDetail.finished_at ?? '—'}
          </Typography.Text>
          {runDetail.error !== '' && (
            <Typography.Text type="danger">
              {t('v3.namespace.pages.workflows.runs.summary.error')}：{runDetail.error}
            </Typography.Text>
          )}
        </Space>
        {runDetail.steps.map((step) => (
          <div
            key={step.id}
            style={{
              padding: space.md,
              border: `1px solid ${color.border}`,
              borderRadius: radius.card,
              display: 'flex',
              flexDirection: 'column',
              gap: space.sm,
            }}
          >
            <Space wrap align="center">
              <Typography.Text strong>
                {t('v3.namespace.pages.workflows.runs.stepNo', { no: step.step_no })}
              </Typography.Text>
              <Tag>{stageKindLabel(step.kind)}</Tag>
              <span>
                {step.plugin}@{step.plugin_version}
              </span>
              <Tag color={STEP_STATUS_COLORS[step.status]}>
                {stepStatusLabel(step.status)}
              </Tag>
            </Space>
            <Space wrap size={space.sm}>
              <Typography.Text type="secondary">
                {t('v3.namespace.pages.workflows.runs.duration')}：
                {formatDuration(step.duration_ms)}
              </Typography.Text>
              <Typography.Text type="secondary">
                {t('v3.namespace.pages.workflows.runs.configHash')}：<code>{step.config_hash}</code>
              </Typography.Text>
              <Typography.Text type="secondary">
                {t('v3.namespace.pages.workflows.runs.attemptCount')}：{step.attempt_count}
              </Typography.Text>
            </Space>
            {step.error !== '' && (
              <Typography.Text type="danger">
                {t('v3.namespace.pages.workflows.runs.errorLabel')}：{step.error}
              </Typography.Text>
            )}
            <details open>
              <summary>{t('v3.namespace.pages.workflows.runs.config')}</summary>
              <pre style={{ margin: 0, overflowX: 'auto' }}>
                {JSON.stringify(step.config ?? {}, null, 2)}
              </pre>
            </details>
            {step.attempts.length > 0 && (
              <details open>
                <summary>{t('v3.namespace.pages.workflows.runs.attempts')}</summary>
                <Space direction="vertical" size={space.xs} style={{ width: '100%' }}>
                  {step.attempts.map((attempt: WorkflowStepAttempt) => (
                    <div
                      key={attempt.attempt_no}
                      style={{
                        padding: space.sm,
                        border: `1px solid ${color.border}`,
                        borderRadius: radius.control,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: space.xs,
                      }}
                    >
                      <Space wrap align="center">
                        <Typography.Text strong>
                          {t('v3.namespace.pages.workflows.runs.attemptNo', {
                            no: attempt.attempt_no,
                          })}
                        </Typography.Text>
                        <Tag color={ATTEMPT_STATUS_COLORS[attempt.status]}>
                          {attemptStatusLabel(attempt.status)}
                        </Tag>
                      </Space>
                      {attempt.error !== '' && (
                        <Typography.Text type="danger">{attempt.error}</Typography.Text>
                      )}
                      <Typography.Text type="secondary">
                        {t('v3.namespace.pages.workflows.runs.attemptStartedAt')}：
                        {attempt.started_at ?? '—'} ·{' '}
                        {t('v3.namespace.pages.workflows.runs.attemptFinishedAt')}：
                        {attempt.finished_at ?? '—'} ·{' '}
                        {t('v3.namespace.pages.workflows.runs.attemptLeaseExpiresAt')}：
                        {attempt.lease_expires_at ?? '—'}
                      </Typography.Text>
                    </div>
                  ))}
                </Space>
              </details>
            )}
            {renderArtifacts(
              t('v3.namespace.pages.workflows.runs.artifactsInput'),
              step.artifacts.input,
            )}
            {renderArtifacts(
              t('v3.namespace.pages.workflows.runs.artifactsOutput'),
              step.artifacts.output,
            )}
          </div>
        ))}
      </Space>
    )
  }

  const availableKinds = STAGE_KINDS.filter((kind) => stagePlugins(kind).length > 0)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: space.lg }}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: space.lg,
        }}
      >
        <div>
          <Typography.Title level={4} style={{ margin: 0 }}>
            {t('v3.namespace.pages.workflows.title')}
          </Typography.Title>
          <Typography.Text type="secondary">
            {t('v3.namespace.pages.workflows.description')}
          </Typography.Text>
        </div>
        {canWrite && (
          <Button type="primary" onClick={openCreate}>
            {t('v3.namespace.pages.workflows.create')}
          </Button>
        )}
      </div>
      <Tabs
        activeKey={tab}
        onChange={switchTab}
        items={[
          {
            key: 'profiles',
            label: t('v3.namespace.pages.workflows.tabs.profiles'),
            children: renderProfiles(),
          },
          {
            key: 'runs',
            label: t('v3.namespace.pages.workflows.tabs.runs'),
            children: renderRuns(),
          },
        ]}
      />

      {editorOpen && (
        <Drawer
          open
          title={
            editorMode === 'edit'
              ? t('v3.namespace.pages.workflows.editor.editTitle')
              : t('v3.namespace.pages.workflows.editor.createTitle')
          }
          width="min(720px, 100vw)"
          onClose={closeEditor}
          footer={
            <Space style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Button onClick={closeEditor}>
                {t('v3.namespace.pages.workflows.editor.cancel')}
              </Button>
              <Button type="primary" loading={editorSaving} onClick={() => void saveEditor()}>
                {t('v3.namespace.pages.workflows.editor.save')}
              </Button>
            </Space>
          }
        >
          <Space direction="vertical" size="middle" style={{ width: '100%' }}>
            {editorSubmitError !== null && (
              <Alert type="error" showIcon message={editorSubmitError} />
            )}
            {editorErrors.length > 0 && (
              <Alert
                type="error"
                showIcon
                message={
                  <ul style={{ margin: 0, paddingLeft: space.lg }}>
                    {editorErrors.map((error) => (
                      <li key={error}>{error}</li>
                    ))}
                  </ul>
                }
              />
            )}
            <Space direction="vertical" size={space.xs} style={{ width: '100%' }}>
              <Typography.Text>{t('v3.namespace.pages.workflows.editor.name')}</Typography.Text>
              <Input
                aria-label={t('v3.namespace.pages.workflows.editor.name')}
                value={editorName}
                disabled={editorMode === 'edit'}
                maxLength={128}
                placeholder={t('v3.namespace.pages.workflows.editor.namePlaceholder')}
                onChange={(event) => {
                  setEditorName(event.target.value)
                  setEditorErrors([])
                }}
              />
            </Space>
            <Space direction="vertical" size={space.xs} style={{ width: '100%' }}>
              <Typography.Text>
                {t('v3.namespace.pages.workflows.editor.contentKind')}
              </Typography.Text>
              <div className="workflow-content-kind">
                <Select
                  aria-label={t('v3.namespace.pages.workflows.editor.contentKind')}
                  disabled={editorMode === 'edit'}
                  value={editorContentKind}
                  style={{ width: '100%', maxWidth: 240 }}
                  options={[
                    { value: 'text', label: t('v3.namespace.pages.workflows.contentKindText') },
                    { value: 'excel', label: t('v3.namespace.pages.workflows.contentKindExcel') },
                  ]}
                  onChange={(value: ContentKind) => {
                    setEditorContentKind(value)
                    setEditorErrors([])
                  }}
                />
              </div>
            </Space>
            <Space direction="vertical" size={space.xs} style={{ width: '100%' }}>
              <Typography.Text>{t('v3.namespace.pages.workflows.editor.purpose')}</Typography.Text>
              <div className="workflow-purpose">
                <Select
                  aria-label={t('v3.namespace.pages.workflows.editor.purpose')}
                  value={editorPurpose}
                  style={{ width: '100%', maxWidth: 240 }}
                  options={PURPOSES.map((purpose) => ({
                    value: purpose,
                    label: purposeLabel(purpose),
                  }))}
                  onChange={(value: WorkflowProfilePurpose) => {
                    setEditorPurpose(value)
                    setEditorErrors([])
                  }}
                />
              </div>
              <Typography.Text type="secondary">{purposeHint(editorPurpose)}</Typography.Text>
            </Space>
            <Space direction="vertical" size={space.sm} style={{ width: '100%' }}>
              <Space wrap align="center">
                <Typography.Text>
                  {t('v3.namespace.pages.workflows.editor.stages')}
                </Typography.Text>
                <Tooltip
                  title={
                    editorStages.length >= MAX_STAGES
                      ? t('v3.namespace.pages.workflows.editor.stagesMax', { max: MAX_STAGES })
                      : ''
                  }
                >
                  <Button
                    size="small"
                    disabled={editorStages.length >= MAX_STAGES}
                    onClick={() => setAddMenuOpen((value) => !value)}
                  >
                    {t('v3.namespace.pages.workflows.editor.addStage')}
                  </Button>
                </Tooltip>
                <Typography.Text type="secondary">
                  {t('v3.namespace.pages.workflows.editor.stagePluginsHint')}
                </Typography.Text>
              </Space>
              {addMenuOpen && (
                <div
                  className="workflow-add-stage-menu"
                  style={{
                    padding: space.md,
                    border: `1px solid ${color.border}`,
                    borderRadius: radius.card,
                    background: color.bgPage,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: space.sm,
                  }}
                >
                  {pluginEntry?.error != null ? (
                    <Alert
                      type="error"
                      showIcon
                      message={t('v3.namespace.pages.workflows.editor.pluginsLoadFailed', {
                        reason: pluginEntry.error,
                      })}
                      action={
                        <Button size="small" onClick={() => void reloadPlugins(id)}>
                          {t('v3.namespace.pages.workflows.retry')}
                        </Button>
                      }
                    />
                  ) : pluginEntry === undefined || (!pluginEntry.loaded && pluginEntry.loading) ? (
                    <Typography.Text type="secondary">
                      {t('v3.namespace.pages.workflows.editor.pluginsLoading')}
                    </Typography.Text>
                  ) : (
                    <>
                      {availableKinds.map((kind) => {
                        const candidates = stagePlugins(kind)
                        if (candidates.length === 0) return null
                        return (
                          <Space key={kind} direction="vertical" size={space.xs}>
                            <Typography.Text type="secondary">
                              {stageKindLabel(kind)}
                            </Typography.Text>
                            <Space wrap>
                              {candidates.map((item) => (
                                <Button
                                  key={`${item.key}-${kind}`}
                                  size="small"
                                  onClick={() => addStage(kind, item)}
                                >
                                  {pluginLabel(item.key)} {item.key}@{item.version}
                                </Button>
                              ))}
                            </Space>
                          </Space>
                        )
                      })}
                      {availableKinds.length === 0 && (
                        <Typography.Text type="secondary">
                          {t('v3.namespace.pages.workflows.editor.noPlugins')}
                        </Typography.Text>
                      )}
                    </>
                  )}
                </div>
              )}
              {editorStages.map((stage, index) => {
                const options = stagePlugins(stage.kind).map((item) => ({
                  value: `${item.key}@${item.version}`,
                  label: `${pluginLabel(item.key)} ${item.key}@${item.version}`,
                }))
                if (!options.some((option) => option.value === stage.plugin)) {
                  options.push({
                    value: stage.plugin,
                    label: `${pluginLabel(pluginKeyOf(stage.plugin))} ${stage.plugin}`,
                  })
                }
                return (
                  <div
                    key={`${index}-${stage.kind}-${stage.plugin}`}
                    className="workflow-stage"
                    style={{
                      padding: space.md,
                      border: `1px solid ${color.border}`,
                      borderRadius: radius.card,
                      background: color.bgSurface,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: space.sm,
                    }}
                  >
                    <Space wrap align="center">
                      <Tag>{index + 1}</Tag>
                      <Tag>{stageKindLabel(stage.kind)}</Tag>
                      <Select
                        aria-label={t('v3.namespace.pages.workflows.editor.plugin')}
                        value={stage.plugin}
                        style={{ minWidth: 260 }}
                        options={options}
                        onChange={(value: string) => {
                          const item = pluginItems.find(
                            (candidate) => `${candidate.key}@${candidate.version}` === value,
                          )
                          updateStage(index, {
                            plugin: value,
                            config:
                              item === undefined
                                ? stage.config
                                : initialSchemaValue(item.config_schema),
                          })
                        }}
                      />
                      <Tooltip title={t('v3.namespace.pages.workflows.editor.moveUp')}>
                        <Button
                          size="small"
                          aria-label={t('v3.namespace.pages.workflows.editor.moveUp')}
                          disabled={index === 0}
                          icon={<ArrowUpOutlined />}
                          onClick={() => moveStage(index, -1)}
                        />
                      </Tooltip>
                      <Tooltip title={t('v3.namespace.pages.workflows.editor.moveDown')}>
                        <Button
                          size="small"
                          aria-label={t('v3.namespace.pages.workflows.editor.moveDown')}
                          disabled={index === editorStages.length - 1}
                          icon={<ArrowDownOutlined />}
                          onClick={() => moveStage(index, 1)}
                        />
                      </Tooltip>
                      <Tooltip title={t('v3.namespace.pages.workflows.editor.removeStage')}>
                        <Button
                          size="small"
                          danger
                          aria-label={t('v3.namespace.pages.workflows.editor.removeStage')}
                          icon={<DeleteOutlined />}
                          onClick={() => removeStage(index)}
                        />
                      </Tooltip>
                    </Space>
                    <SchemaForm
                      schema={schemaForPlugin(stage.plugin)}
                      value={stage.config}
                      errors={stageConfigErrors[index] ?? {}}
                      onChange={(config) => updateStage(index, { config })}
                    />
                  </div>
                )
              })}
            </Space>
          </Space>
        </Drawer>
      )}

      {detailId !== null && (
        <Drawer
          open
          title={t('v3.namespace.pages.workflows.runs.detailTitle')}
          width="min(720px, 100vw)"
          onClose={closeRun}
        >
          {renderRunDetail()}
        </Drawer>
      )}
    </div>
  )
}
