import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import {
  Alert,
  App,
  Button,
  Form,
  Input,
  Modal,
  Popconfirm,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
  Upload,
} from 'antd'
import type { TableProps } from 'antd'
import type {
  QaPairImportResponse,
  QaPairResponse,
  QaPairUpdateRequest,
} from '@corekg/contracts'
import { useTranslation } from 'react-i18next'
import { PageState } from '../../components/PageState'
import { color, radius, space } from '../../design/tokens'
import { useNamespacePluginsStore } from '../../namespace/plugins'
import { DisabledPluginNotice } from '../../plugins/DisabledPluginNotice'
import { QaImportSmartModal } from './QaImportSmartModal'
import {
  bulkCreateQaPairs,
  createQaPair,
  deleteQaPair,
  importQaPairs,
  listQaPairs,
  setQaPairsEnabled,
  updateQaPair,
} from '@/api/v3/domains/qa'

const PAGE_SIZE = 20
const PLUGIN_KEY = 'document.qa'

interface SubRow {
  key: string
  id: string | undefined
  question: string
  deleted: boolean
}

function reasonOf(caught: unknown, fallback: string): string {
  return caught instanceof Error && caught.message !== '' ? caught.message : fallback
}

export function QaPage(): ReactNode {
  const { id = '' } = useParams<{ id: string }>()
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [searchParams, setSearchParams] = useSearchParams()
  const qParam = searchParams.get('q') ?? ''

  const pluginEntry = useNamespacePluginsStore((state) => state.entries[id])
  const loadPlugins = useNamespacePluginsStore((state) => state.load)

  const [items, setItems] = useState<QaPairResponse[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [searchInput, setSearchInput] = useState(qParam)

  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<QaPairResponse | null>(null)
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState('')
  const [subs, setSubs] = useState<SubRow[]>([])
  const [modalError, setModalError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const subSeq = useRef(0)

  const [togglingId, setTogglingId] = useState<string | null>(null)
  const [toggleError, setToggleError] = useState<{ id: string; message: string } | null>(
    null,
  )
  const [deletingId, setDeletingId] = useState<string | null>(null)

  const [importOpen, setImportOpen] = useState(false)
  const [smartImportOpen, setSmartImportOpen] = useState(false)
  const [importPreview, setImportPreview] = useState<QaPairImportResponse | null>(null)
  const [importError, setImportError] = useState<string | null>(null)
  const [importParsing, setImportParsing] = useState(false)
  const [importing, setImporting] = useState(false)

  const refresh = () => setReloadToken((value) => value + 1)

  useEffect(() => {
    if (id === '') return
    if (pluginEntry === undefined || (!pluginEntry.loaded && !pluginEntry.loading)) {
      void loadPlugins(id)
    }
  }, [id, pluginEntry, loadPlugins])

  useEffect(() => {
    setSearchInput(qParam)
    setPage(1)
  }, [qParam])

  useEffect(() => {
    const timer = setTimeout(() => {
      const trimmed = searchInput.trim()
      if (trimmed === qParam) return
      const next = new URLSearchParams(searchParams)
      if (trimmed === '') next.delete('q')
      else next.set('q', trimmed)
      setSearchParams(next, { replace: true })
    }, 250)
    return () => clearTimeout(timer)
  }, [searchInput, qParam, searchParams, setSearchParams])

  useEffect(() => {
    if (id === '') return
    let cancelled = false
    setLoading(true)
    setError(null)
    void listQaPairs(id, {
      ...(qParam === '' ? {} : { q: qParam }),
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
    })
      .then((res) => {
        if (cancelled) return
        setItems(res.items)
        setTotal(res.total)
      })
      .catch((caught: unknown) => {
        if (!cancelled) setError(reasonOf(caught, '加载失败'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [id, qParam, page, reloadToken])

  const pluginLoaded = pluginEntry?.loaded === true
  const plugin = pluginEntry?.items.find((item) => item.key === PLUGIN_KEY)
  const enabled = plugin?.enabled === true
  const showDisabled = pluginLoaded && !enabled
  const canWrite = enabled

  const sourceLabel = (source: string): string => {
    if (source === 'manul_import' || source === 'manual') {
      return t('v3.namespace.pages.qa.sourceManual')
    }
    if (source === 'file_import') return t('v3.namespace.pages.qa.sourceFile')
    return source
  }

  const openCreate = () => {
    setEditing(null)
    setQuestion('')
    setAnswer('')
    setSubs([])
    setModalError(null)
    setModalOpen(true)
  }

  const openEdit = (pair: QaPairResponse) => {
    setEditing(pair)
    setQuestion(pair.question)
    setAnswer(pair.answer)
    setSubs(
      pair.sub_questions.map((child) => ({
        key: `id:${child.id}`,
        id: child.id,
        question: child.question,
        deleted: false,
      })),
    )
    setModalError(null)
    setModalOpen(true)
  }

  const addSub = () => {
    subSeq.current += 1
    setSubs((prev) => [
      ...prev,
      { key: `new:${subSeq.current}`, id: undefined, question: '', deleted: false },
    ])
  }

  const removeSub = (key: string) => {
    setSubs((prev) =>
      prev
        .map((row) => (row.key === key && row.id !== undefined ? { ...row, deleted: true } : row))
        .filter((row) => !(row.key === key && row.id === undefined)),
    )
  }

  const updateSub = (key: string, value: string) => {
    setSubs((prev) =>
      prev.map((row) => (row.key === key ? { ...row, question: value } : row)),
    )
  }

  const submitModal = async () => {
    const trimmedQuestion = question.trim()
    const trimmedAnswer = answer.trim()
    if (trimmedQuestion === '') {
      setModalError(t('v3.namespace.pages.qa.questionRequired'))
      return
    }
    if (trimmedAnswer === '') {
      setModalError(t('v3.namespace.pages.qa.answerRequired'))
      return
    }
    const active = subs.filter((row) => !row.deleted)
    if (active.some((row) => row.question.trim() === '')) {
      setModalError(t('v3.namespace.pages.qa.subQuestionRequired'))
      return
    }
    setSaving(true)
    setModalError(null)
    try {
      if (editing === null) {
        await createQaPair({
          namespace_id: id,
          question: trimmedQuestion,
          answer: trimmedAnswer,
          sub_questions: active.map((row) => row.question.trim()),
        })
        message.success(t('v3.namespace.pages.qa.created'))
      } else {
        const subQuestions: NonNullable<QaPairUpdateRequest['sub_questions']> = subs.map(
          (row) => {
            if (row.id !== undefined) {
              return row.deleted
                ? { id: row.id, question: row.question.trim(), deleted: true }
                : { id: row.id, question: row.question.trim() }
            }
            return { question: row.question.trim() }
          },
        )
        await updateQaPair(id, editing.id, {
          question: trimmedQuestion,
          answer: trimmedAnswer,
          sub_questions: subQuestions,
        })
        message.success(t('v3.namespace.pages.qa.updated'))
      }
      setModalOpen(false)
      refresh()
    } catch (caught) {
      setModalError(
        t('v3.namespace.pages.qa.saveFailed', {
          reason: reasonOf(caught, ''),
        }),
      )
    } finally {
      setSaving(false)
    }
  }

  const handleToggle = async (row: QaPairResponse, nextEnabled: boolean) => {
    setTogglingId(row.id)
    setToggleError(null)
    try {
      await setQaPairsEnabled({ namespace_id: id, ids: [row.id], enabled: nextEnabled })
      message.success(t('v3.namespace.pages.qa.toggleSuccess'))
      setItems((prev) =>
        prev.map((item) =>
          item.id === row.id ? { ...item, enabled: nextEnabled } : item,
        ),
      )
    } catch (caught) {
      setToggleError({
        id: row.id,
        message: t('v3.namespace.pages.qa.toggleFailed', {
          reason: reasonOf(caught, ''),
        }),
      })
      refresh()
    } finally {
      setTogglingId(null)
    }
  }

  const handleDelete = async (row: QaPairResponse) => {
    setDeletingId(row.id)
    try {
      await deleteQaPair(row.id)
      message.success(t('v3.namespace.pages.qa.deleted'))
      refresh()
    } catch (caught) {
      message.error(
        t('v3.namespace.pages.qa.deleteFailed', {
          reason: reasonOf(caught, ''),
        }),
      )
    } finally {
      setDeletingId(null)
    }
  }

  const openImport = () => {
    setImportPreview(null)
    setImportError(null)
    setImportParsing(false)
    setImporting(false)
    setImportOpen(true)
  }

  const handleImportFile = async (file: File | null) => {
    if (file === null) return
    setImportPreview(null)
    setImportError(null)
    setImportParsing(true)
    try {
      const res = await importQaPairs(id, file)
      setImportPreview(res)
    } catch (caught) {
      setImportError(
        t('v3.namespace.pages.qa.importFailed', {
          reason: reasonOf(caught, ''),
        }),
      )
    } finally {
      setImportParsing(false)
    }
  }

  const handleImportConfirm = async () => {
    if (importPreview === null || importPreview.items.length === 0) return
    setImporting(true)
    setImportError(null)
    try {
      const count = importPreview.items.length
      await bulkCreateQaPairs({
        namespace_id: id,
        items: importPreview.items.map((item) => ({
          question: item.question,
          answer: item.answer,
          ...(item.source_document_public_id === undefined
            ? {}
            : { source_document_public_id: item.source_document_public_id }),
          ...(item.source_sheet_public_id === undefined
            ? {}
            : { source_sheet_public_id: item.source_sheet_public_id }),
          ...(item.source_row === undefined ? {} : { source_row: item.source_row }),
        })),
      })
      message.success(t('v3.namespace.pages.qa.imported', { count }))
      setImportOpen(false)
      refresh()
    } catch (caught) {
      setImportError(
        t('v3.namespace.pages.qa.importSaveFailed', {
          reason: reasonOf(caught, ''),
        }),
      )
    } finally {
      setImporting(false)
    }
  }

  const visibleSubs = subs.filter((row) => !row.deleted)

  const columns: TableProps<QaPairResponse>['columns'] = [
    {
      title: t('v3.namespace.pages.qa.columnQuestion'),
      dataIndex: 'question',
      key: 'question',
      render: (value: string) => (
        <Tooltip title={value}>
          <span
            style={{
              display: 'inline-block',
              maxWidth: 260,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              verticalAlign: 'bottom',
            }}
          >
            {value}
          </span>
        </Tooltip>
      ),
    },
    {
      title: t('v3.namespace.pages.qa.columnAnswer'),
      dataIndex: 'answer',
      key: 'answer',
      render: (value: string) => (
        <Tooltip title={value}>
          <span
            style={{
              display: 'inline-block',
              maxWidth: 320,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              verticalAlign: 'bottom',
            }}
          >
            {value}
          </span>
        </Tooltip>
      ),
    },
    {
      title: t('v3.namespace.pages.qa.columnSource'),
      dataIndex: 'source_from',
      key: 'source_from',
      render: (value: string) => sourceLabel(value),
    },
    {
      title: t('v3.namespace.pages.qa.columnEnabled'),
      key: 'enabled',
      render: (_: unknown, row: QaPairResponse) => (
        <div>
          {canWrite ? (
            <Switch
              checked={row.enabled}
              loading={togglingId === row.id}
              aria-label={
                row.enabled
                  ? t('v3.namespace.pages.qa.disableAction')
                  : t('v3.namespace.pages.qa.enableAction')
              }
              onChange={(checked) => void handleToggle(row, checked)}
            />
          ) : (
            <Tag>
              {row.enabled
                ? t('v3.namespace.pages.qa.statusEnabled')
                : t('v3.namespace.pages.qa.statusDisabled')}
            </Tag>
          )}
          {toggleError?.id === row.id && (
            <Typography.Text type="danger" style={{ display: 'block' }}>
              {toggleError.message}
            </Typography.Text>
          )}
        </div>
      ),
    },
    {
      title: t('v3.namespace.pages.qa.columnUpdatedAt'),
      dataIndex: 'updated_at',
      key: 'updated_at',
    },
    ...(canWrite
      ? ([
          {
            title: t('v3.namespace.pages.qa.columnActions'),
            key: 'actions',
            render: (_: unknown, row: QaPairResponse) => (
              <Space>
                <Button type="link" size="small" onClick={() => openEdit(row)}>
                  {t('v3.namespace.pages.qa.edit')}
                </Button>
                <Popconfirm
                  title={t('v3.namespace.pages.qa.deleteConfirmTitle')}
                  description={t('v3.namespace.pages.qa.deleteDescription')}
                  okText={t('v3.namespace.pages.qa.deleteOk')}
                  cancelText={t('v3.namespace.pages.qa.cancel')}
                  okButtonProps={{ danger: true }}
                  onConfirm={() => void handleDelete(row)}
                >
                  <Button type="link" size="small" danger loading={deletingId === row.id}>
                    {t('v3.namespace.pages.qa.delete')}
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ] satisfies NonNullable<TableProps<QaPairResponse>['columns']>)
      : []),
  ]

  const isEmpty = !loading && error === null && items.length === 0

  return (
    <div className="v3-page">
      <div className="v3-page-header">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: space.sm }}>
            <Typography.Title level={3} style={{ margin: 0 }}>
              {t('v3.namespace.pages.qa.title')}
            </Typography.Title>
            <Tag color="purple">{t('v3.namespace.pages.qa.badge')}</Tag>
          </div>
          <p className="v3-page-subtitle">{t('v3.namespace.pages.qa.subtitle')}</p>
        </div>
        {canWrite && !isEmpty && (
          <div className="v3-page-actions">
            <Space>
              <Button onClick={openImport}>{t('v3.namespace.pages.qa.import')}</Button>
              <Button onClick={() => setSmartImportOpen(true)}>
                {t('v3.namespace.pages.qa.smartImportButton')}
              </Button>
              <Button type="primary" onClick={openCreate}>
                {t('v3.namespace.pages.qa.create')}
              </Button>
            </Space>
          </div>
        )}
      </div>

      {showDisabled && <DisabledPluginNotice namespaceId={id} pluginKey={PLUGIN_KEY} />}

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: space.md,
          flexWrap: 'wrap',
          marginBottom: space.md,
        }}
      >
        <Input
          aria-label={t('v3.namespace.pages.qa.searchPlaceholder')}
          placeholder={t('v3.namespace.pages.qa.searchPlaceholder')}
          allowClear
          value={searchInput}
          style={{ maxWidth: 320 }}
          onChange={(event) => setSearchInput(event.target.value)}
        />
        {!loading && error === null && (
          <Typography.Text type="secondary">
            {t('v3.namespace.pages.qa.total', { total })}
          </Typography.Text>
        )}
      </div>

      {loading ? (
        <PageState kind="loading" />
      ) : error !== null ? (
        <PageState
          kind="error"
          message={t('v3.namespace.pages.qa.loadError', { reason: error })}
          onRetry={refresh}
        />
      ) : isEmpty ? (
        <PageState
          kind="empty"
          title={
            canWrite
              ? t('v3.namespace.pages.qa.emptyWrite')
              : t('v3.namespace.pages.qa.empty')
          }
          action={
            canWrite ? (
              <Space>
                <Button onClick={() => setSmartImportOpen(true)}>
                  {t('v3.namespace.pages.qa.smartImportButton')}
                </Button>
                <Button type="primary" onClick={openCreate}>
                  {t('v3.namespace.pages.qa.create')}
                </Button>
              </Space>
            ) : undefined
          }
        />
      ) : (
        <Table<QaPairResponse>
          rowKey="id"
          columns={columns}
          dataSource={items}
          scroll={{ x: 'max-content' }}
          pagination={{
            current: page,
            pageSize: PAGE_SIZE,
            total,
            showSizeChanger: false,
            onChange: (next) => setPage(next),
          }}
        />
      )}

      {modalOpen && (
        <Modal
          open
          title={
            editing === null
              ? t('v3.namespace.pages.qa.createTitle')
              : t('v3.namespace.pages.qa.editTitle')
          }
          okText={t('v3.namespace.pages.qa.save')}
          cancelText={t('v3.namespace.pages.qa.cancel')}
          confirmLoading={saving}
          onOk={() => void submitModal()}
          onCancel={() => setModalOpen(false)}
        >
          {modalError !== null && (
            <Alert
              type="error"
              showIcon
              message={modalError}
              style={{ marginBottom: space.md }}
            />
          )}
          <Form layout="vertical">
            <Form.Item label={t('v3.namespace.pages.qa.questionLabel')} required>
              <Input
                aria-label={t('v3.namespace.pages.qa.questionLabel')}
                maxLength={4000}
                value={question}
                onChange={(event) => setQuestion(event.target.value)}
              />
            </Form.Item>
            <Form.Item label={t('v3.namespace.pages.qa.answerLabel')} required>
              <Input.TextArea
                aria-label={t('v3.namespace.pages.qa.answerLabel')}
                rows={4}
                maxLength={200000}
                value={answer}
                onChange={(event) => setAnswer(event.target.value)}
              />
            </Form.Item>
            <Form.Item label={t('v3.namespace.pages.qa.subQuestionsLabel')}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
                {visibleSubs.map((row, index) => (
                  <div key={row.key} style={{ display: 'flex', gap: space.sm }}>
                    <Input
                      aria-label={t('v3.namespace.pages.qa.subQuestionLabel', {
                        index: index + 1,
                      })}
                      placeholder={t('v3.namespace.pages.qa.subQuestionPlaceholder')}
                      maxLength={4000}
                      value={row.question}
                      onChange={(event) => updateSub(row.key, event.target.value)}
                    />
                    <Button
                      aria-label={t('v3.namespace.pages.qa.removeSubQuestion', {
                        index: index + 1,
                      })}
                      onClick={() => removeSub(row.key)}
                    >
                      ×
                    </Button>
                  </div>
                ))}
                <Button type="dashed" onClick={addSub}>
                  {t('v3.namespace.pages.qa.addSubQuestion')}
                </Button>
              </div>
            </Form.Item>
          </Form>
        </Modal>
      )}

      {canWrite && smartImportOpen && (
        <QaImportSmartModal
          namespaceId={id}
          onClose={() => setSmartImportOpen(false)}
          onImported={refresh}
        />
      )}

      {canWrite && importOpen && (
        <Modal
          open
          title={t('v3.namespace.pages.qa.importTitle')}
          onCancel={() => setImportOpen(false)}
          footer={
            <Space>
              <Button onClick={() => setImportOpen(false)}>
                {t('v3.namespace.pages.qa.close')}
              </Button>
              {importPreview !== null && importPreview.items.length > 0 && (
                <Button
                  type="primary"
                  loading={importing}
                  onClick={() => void handleImportConfirm()}
                >
                  {t('v3.namespace.pages.qa.importConfirm', {
                    count: importPreview.items.length,
                  })}
                </Button>
              )}
            </Space>
          }
        >
          {importError !== null && (
            <Alert
              type="error"
              showIcon
              message={importError}
              style={{ marginBottom: space.md }}
            />
          )}
          <Form layout="vertical">
            <Form.Item
              label={t('v3.namespace.pages.qa.importFileLabel')}
              extra={t('v3.namespace.pages.qa.importFileHint')}
            >
              <Upload
                accept=".xlsx,.csv"
                showUploadList={false}
                disabled={importParsing || importing}
                aria-label={t('v3.namespace.pages.qa.importFileLabel')}
                beforeUpload={(file) => {
                  void handleImportFile(file)
                  return false
                }}
              >
                <Button disabled={importParsing || importing}>
                  {t('v3.namespace.pages.qa.importFileLabel')}
                </Button>
              </Upload>
            </Form.Item>
          </Form>
          {importParsing && (
            <Typography.Text>{t('v3.namespace.pages.qa.importParsing')}</Typography.Text>
          )}
          {importPreview !== null && importPreview.items.length === 0 && (
            <Alert type="info" showIcon message={t('v3.namespace.pages.qa.importEmpty')} />
          )}
          {importPreview !== null && importPreview.items.length > 0 && (
            <div>
              <Typography.Title level={5}>
                {t('v3.namespace.pages.qa.importPreviewTitle', {
                  count: importPreview.items.length,
                })}
              </Typography.Title>
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: space.sm,
                  maxHeight: 280,
                  overflowY: 'auto',
                }}
              >
                {importPreview.items.map((item, index) => (
                  <div
                    key={index}
                    style={{
                      padding: space.sm,
                      border: `1px solid ${color.border}`,
                      borderRadius: radius.control,
                    }}
                  >
                    <Typography.Text strong>{item.question}</Typography.Text>
                    <div>
                      <Typography.Text type="secondary">{item.answer}</Typography.Text>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Modal>
      )}
    </div>
  )
}
