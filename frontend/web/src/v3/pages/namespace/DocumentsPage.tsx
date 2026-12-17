import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import {
  Alert,
  App,
  Button,
  Drawer,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd'
import type { TableProps } from 'antd'
import type {
  DocumentResponse,
  DocumentVersionResponse,
} from '@corekg/contracts'
import { useTranslation } from 'react-i18next'
import { PageState } from '../../components/PageState'
import { space } from '../../design/tokens'
import { useNamespacePluginsStore } from '../../namespace/plugins'
import { useNamespaceStore } from '../../namespace/store'
import {
  deleteDocument,
  getDocument,
  getPreviewUrl,
  listDocuments,
  switchCurrentVersion,
  uploadDocument,
  uploadDocumentVersion,
} from '@/api/v3/domains/documents'
import { getDocumentTags, getTagTree, setDocumentTags } from '@/api/v3/domains/tags'

const PAGE_SIZE = 20
const TAGS_PLUGIN_KEY = 'document.tags'

function reasonOf(caught: unknown, fallback: string): string {
  return caught instanceof Error && caught.message !== '' ? caught.message : fallback
}

function isCurrentVersion(
  version: DocumentVersionResponse,
  document: DocumentResponse,
): boolean {
  if (document.current_version_id === null) return false
  return String(document.current_version_id) === version.id || document.current_version_id === version.version_no
}

export function DocumentsPage(): ReactNode {
  const { id = '' } = useParams<{ id: string }>()
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [searchParams, setSearchParams] = useSearchParams()
  const qParam = searchParams.get('q') ?? ''
  const docParam = searchParams.get('doc')

  const namespace = useNamespaceStore((state) =>
    state.namespaces.find((item) => item.id === id),
  )
  const isAdmin = namespace?.is_admin === true
  const pluginEntry = useNamespacePluginsStore((state) => state.entries[id])
  const loadPlugins = useNamespacePluginsStore((state) => state.load)

  const [items, setItems] = useState<DocumentResponse[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [listError, setListError] = useState<string | null>(null)
  const [listToken, setListToken] = useState(0)
  const [searchInput, setSearchInput] = useState(qParam)

  const [uploadOpen, setUploadOpen] = useState(false)
  const [uploadFile, setUploadFile] = useState<File | null>(null)
  const [uploadTitle, setUploadTitle] = useState('')
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)

  const [detail, setDetail] = useState<{
    document: DocumentResponse
    versions: DocumentVersionResponse[]
  } | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [detailToken, setDetailToken] = useState(0)
  const [tagGroups, setTagGroups] = useState<Array<{ id: string; name: string; tags: Array<{ id: string; name: string }> }>>([])
  const [selectedTags, setSelectedTags] = useState<string[]>([])
  const [savingTags, setSavingTags] = useState(false)

  const [versionFile, setVersionFile] = useState<File | null>(null)
  const [versionInputKey, setVersionInputKey] = useState(0)
  const [versionUploadError, setVersionUploadError] = useState<string | null>(null)
  const [uploadingVersion, setUploadingVersion] = useState(false)

  const [deleting, setDeleting] = useState(false)

  const refreshList = useCallback(() => setListToken((value) => value + 1), [])
  const refreshDetail = useCallback(() => setDetailToken((value) => value + 1), [])

  useEffect(() => {
    if (id === '') return
    if (pluginEntry === undefined || (!pluginEntry.loaded && !pluginEntry.loading)) {
      void loadPlugins(id)
    }
  }, [id, pluginEntry, loadPlugins])

  useEffect(() => {
    setSearchInput(qParam)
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
    setListError(null)
    void listDocuments(id, {
      q: qParam === '' ? undefined : qParam,
      limit: PAGE_SIZE,
    })
      .then((res) => {
        if (cancelled) return
        setItems(res.items)
        setNextCursor(res.next_cursor)
      })
      .catch((caught: unknown) => {
        if (!cancelled) setListError(reasonOf(caught, '加载失败'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [id, qParam, listToken])

  useEffect(() => {
    if (id === '' || docParam === null || docParam === '') return
    let cancelled = false
    setDetailLoading(true)
    setDetailError(null)
    setDetail(null)
    setSelectedTags([])
    setTagGroups([])
    setVersionUploadError(null)
    setVersionFile(null)
    setVersionInputKey((value) => value + 1)
    void getDocument(docParam)
      .then((res) => {
        if (cancelled) return
        setDetail(res)
      })
      .catch((caught: unknown) => {
        if (!cancelled) setDetailError(reasonOf(caught, '加载失败'))
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false)
      })
    void getDocumentTags(docParam)
      .then((res) => {
        if (!cancelled) setSelectedTags(res.tag_ids)
      })
      .catch(() => {})
    void getTagTree(id)
      .then((res) => {
        if (!cancelled) setTagGroups(res.groups)
      })
      .catch(() => {
        if (!cancelled) setTagGroups([])
      })
    return () => {
      cancelled = true
    }
  }, [id, docParam, detailToken])

  const setDocParam = (docId: string | null) => {
    const next = new URLSearchParams(searchParams)
    if (docId === null) next.delete('doc')
    else next.set('doc', docId)
    setSearchParams(next)
  }

  const openUpload = () => {
    setUploadFile(null)
    setUploadTitle('')
    setUploadError(null)
    setUploadOpen(true)
  }

  const submitUpload = async () => {
    if (uploadFile === null) {
      setUploadError(t('v3.namespace.pages.docs.fileRequired'))
      return
    }
    setUploading(true)
    setUploadError(null)
    try {
      await uploadDocument(id, uploadFile, {
        title: uploadTitle.trim() === '' ? undefined : uploadTitle.trim(),
      })
      message.success(t('v3.namespace.pages.docs.uploaded'))
      setUploadOpen(false)
      refreshList()
    } catch (caught) {
      setUploadError(
        t('v3.namespace.pages.docs.uploadFailed', {
          reason: reasonOf(caught, ''),
        }),
      )
    } finally {
      setUploading(false)
    }
  }

  const loadMore = async () => {
    if (nextCursor === null || loadingMore) return
    setLoadingMore(true)
    try {
      const res = await listDocuments(id, {
        q: qParam === '' ? undefined : qParam,
        limit: PAGE_SIZE,
        cursor: nextCursor,
      })
      setItems((prev) => [...prev, ...res.items])
      setNextCursor(res.next_cursor)
    } catch (caught) {
      message.error(
        t('v3.namespace.pages.docs.loadError', {
          reason: reasonOf(caught, ''),
        }),
      )
    } finally {
      setLoadingMore(false)
    }
  }

  const handlePreview = async (versionNo: number) => {
    if (docParam === null) return
    try {
      const res = await getPreviewUrl(docParam, versionNo)
      window.open(res.url, '_blank', 'noopener,noreferrer')
    } catch (caught) {
      message.error(
        t('v3.namespace.pages.docs.previewFailed', {
          reason: reasonOf(caught, ''),
        }),
      )
    }
  }

  const handleSwitchCurrent = async (versionNo: number) => {
    if (docParam === null) return
    try {
      await switchCurrentVersion(docParam, versionNo)
      message.success(t('v3.namespace.pages.docs.setCurrentSuccess'))
      refreshDetail()
      refreshList()
    } catch (caught) {
      message.error(
        t('v3.namespace.pages.docs.setCurrentFailed', {
          reason: reasonOf(caught, ''),
        }),
      )
    }
  }

  const handleUploadVersion = async () => {
    if (docParam === null) return
    if (versionFile === null) {
      setVersionUploadError(t('v3.namespace.pages.docs.fileRequired'))
      return
    }
    setUploadingVersion(true)
    setVersionUploadError(null)
    try {
      await uploadDocumentVersion(docParam, versionFile)
      message.success(t('v3.namespace.pages.docs.versionUploaded'))
      setVersionFile(null)
      setVersionInputKey((value) => value + 1)
      refreshDetail()
      refreshList()
    } catch (caught) {
      setVersionUploadError(
        t('v3.namespace.pages.docs.versionUploadFailed', {
          reason: reasonOf(caught, ''),
        }),
      )
    } finally {
      setUploadingVersion(false)
    }
  }

  const handleSaveTags = async () => {
    if (docParam === null) return
    setSavingTags(true)
    try {
      const res = await setDocumentTags(docParam, selectedTags)
      setSelectedTags(res.tag_ids)
      message.success(t('v3.namespace.pages.docs.tagsSaved'))
    } catch (caught) {
      message.error(
        t('v3.namespace.pages.docs.tagsSaveFailed', {
          reason: reasonOf(caught, ''),
        }),
      )
    } finally {
      setSavingTags(false)
    }
  }

  const handleDelete = async () => {
    if (docParam === null) return
    setDeleting(true)
    try {
      await deleteDocument(docParam)
      message.success(t('v3.namespace.pages.docs.deleted'))
      setDocParam(null)
      refreshList()
    } catch (caught) {
      message.error(
        t('v3.namespace.pages.docs.deleteFailed', {
          reason: reasonOf(caught, ''),
        }),
      )
    } finally {
      setDeleting(false)
    }
  }

  const tagsPlugin = pluginEntry?.items.find((item) => item.key === TAGS_PLUGIN_KEY)
  const tagsEnabled = tagsPlugin?.enabled === true
  const canEditTags = isAdmin && tagsEnabled

  const knownTags = tagGroups.flatMap((group) => group.tags)
  const tagNameOf = (tagId: string): string =>
    knownTags.find((tag) => tag.id === tagId)?.name ?? tagId.slice(0, 8)
  const tagOptions = [
    ...knownTags.map((tag) => ({ label: tag.name, value: tag.id })),
    ...selectedTags
      .filter((tagId) => !knownTags.some((tag) => tag.id === tagId))
      .map((tagId) => ({ label: tagNameOf(tagId), value: tagId })),
  ]

  const columns: TableProps<DocumentResponse>['columns'] = [
    { title: t('v3.namespace.pages.docs.columnTitle'), dataIndex: 'title', key: 'title' },
    { title: t('v3.namespace.pages.docs.columnMime'), dataIndex: 'mime_type', key: 'mime_type' },
    {
      title: t('v3.namespace.pages.docs.columnStatus'),
      key: 'status',
      render: (_: unknown, row: DocumentResponse) =>
        row.status === 'active'
          ? t('v3.namespace.pages.docs.statusActive')
          : t('v3.namespace.pages.docs.statusDeleted'),
    },
    {
      title: t('v3.namespace.pages.docs.columnVersion'),
      key: 'current_version',
      render: (_: unknown, row: DocumentResponse) =>
        row.current_version_id === null
          ? t('v3.namespace.pages.docs.noCurrentVersion')
          : t('v3.namespace.pages.docs.hasCurrentVersion'),
    },
    {
      title: t('v3.namespace.pages.docs.columnCreatedAt'),
      dataIndex: 'created_at',
      key: 'created_at',
    },
    {
      title: t('v3.namespace.pages.docs.columnActions'),
      key: 'actions',
      render: (_: unknown, row: DocumentResponse) => (
        <Button type="link" size="small" onClick={() => setDocParam(row.id)}>
          {t('v3.namespace.pages.docs.view')}
        </Button>
      ),
    },
  ]

  const versionColumns: TableProps<DocumentVersionResponse>['columns'] = [
    { title: t('v3.namespace.pages.docs.columnVersionNo'), dataIndex: 'version_no', key: 'version_no' },
    { title: t('v3.namespace.pages.docs.columnParseStatus'), dataIndex: 'parse_status', key: 'parse_status' },
    { title: t('v3.namespace.pages.docs.columnIndexStatus'), dataIndex: 'index_status', key: 'index_status' },
    {
      title: t('v3.namespace.pages.docs.columnVersionStatus'),
      key: 'status',
      render: (_: unknown, row: DocumentVersionResponse) => <Tag>{row.status}</Tag>,
    },
    {
      title: t('v3.namespace.pages.docs.columnActions'),
      key: 'actions',
      render: (_: unknown, row: DocumentVersionResponse) => (
        <Space>
          <Button type="link" size="small" onClick={() => void handlePreview(row.version_no)}>
            {t('v3.namespace.pages.docs.preview')}
          </Button>
          {isAdmin &&
            detail !== null &&
            row.status === 'active' &&
            row.index_status === 'indexed' &&
            !isCurrentVersion(row, detail.document) && (
              <Button
                type="link"
                size="small"
                onClick={() => void handleSwitchCurrent(row.version_no)}
              >
                {t('v3.namespace.pages.docs.setCurrent')}
              </Button>
            )}
        </Space>
      ),
    },
  ]

  const isEmpty = !loading && listError === null && items.length === 0

  return (
    <div className="v3-page">
      <div className="v3-page-header">
        <div>
          <Typography.Title level={3}>{t('v3.namespace.pages.docs.title')}</Typography.Title>
          <p className="v3-page-subtitle">{t('v3.namespace.pages.docs.subtitle')}</p>
        </div>
        <div className="v3-page-actions">
          {isAdmin && !isEmpty && (
            <Button type="primary" onClick={openUpload}>
              {t('v3.namespace.pages.docs.upload')}
            </Button>
          )}
        </div>
      </div>

      <Input.Search
        aria-label={t('v3.namespace.pages.docs.searchPlaceholder')}
        placeholder={t('v3.namespace.pages.docs.searchPlaceholder')}
        allowClear
        value={searchInput}
        style={{ maxWidth: 320, marginBottom: space.md }}
        onChange={(event) => setSearchInput(event.target.value)}
      />

      {loading ? (
        <PageState kind="loading" />
      ) : listError !== null ? (
        <PageState kind="error" message={listError} onRetry={refreshList} />
      ) : isEmpty ? (
        <PageState
          kind="empty"
          title={
            isAdmin
              ? t('v3.namespace.pages.docs.emptyAdmin')
              : t('v3.namespace.pages.docs.emptyMember')
          }
          action={
            isAdmin ? (
              <Button type="primary" onClick={openUpload}>
                {t('v3.namespace.pages.docs.upload')}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <>
          <Table<DocumentResponse>
            rowKey="id"
            columns={columns}
            dataSource={items}
            pagination={false}
            scroll={{ x: 'max-content' }}
          />
          {nextCursor !== null && (
            <div style={{ marginTop: space.md }}>
              <Button loading={loadingMore} onClick={() => void loadMore()}>
                {t('v3.namespace.pages.docs.loadMore')}
              </Button>
            </div>
          )}
        </>
      )}

      {uploadOpen && (
        <Modal
          open
          title={t('v3.namespace.pages.docs.uploadTitle')}
          okText={t('v3.namespace.pages.docs.uploadOk')}
          cancelText={t('v3.namespace.pages.docs.cancel')}
          confirmLoading={uploading}
          onOk={() => void submitUpload()}
          onCancel={() => setUploadOpen(false)}
        >
          {uploadError !== null && (
            <Alert
              type="error"
              showIcon
              message={uploadError}
              style={{ marginBottom: space.md }}
            />
          )}
          <Form layout="vertical">
            <Form.Item label={t('v3.namespace.pages.docs.fileLabel')} required>
              <input
                type="file"
                aria-label={t('v3.namespace.pages.docs.fileLabel')}
                onChange={(event) => setUploadFile(event.target.files?.[0] ?? null)}
              />
            </Form.Item>
            <Form.Item label={t('v3.namespace.pages.docs.titleLabel')}>
              <Input
                aria-label={t('v3.namespace.pages.docs.titleLabel')}
                placeholder={t('v3.namespace.pages.docs.titlePlaceholder')}
                maxLength={200}
                value={uploadTitle}
                onChange={(event) => setUploadTitle(event.target.value)}
              />
            </Form.Item>
          </Form>
        </Modal>
      )}

      {docParam !== null && docParam !== '' && (
        <Drawer
          open
          size="large"
          title={t('v3.namespace.pages.docs.detailTitle')}
          onClose={() => setDocParam(null)}
          footer={
            isAdmin && detail !== null ? (
              <Popconfirm
                title={t('v3.namespace.pages.docs.deleteConfirmTitle')}
                description={t('v3.namespace.pages.docs.deleteConfirmDescription')}
                okText={t('v3.namespace.pages.docs.deleteOk')}
                cancelText={t('v3.namespace.pages.docs.cancel')}
                okButtonProps={{ danger: true }}
                onConfirm={() => void handleDelete()}
              >
                <Button danger loading={deleting}>
                  {t('v3.namespace.pages.docs.deleteDoc')}
                </Button>
              </Popconfirm>
            ) : undefined
          }
        >
          {detailLoading && detail === null ? (
            <PageState kind="loading" rows={3} />
          ) : detailError !== null ? (
            <PageState
              kind="error"
              message={t('v3.namespace.pages.docs.detailLoadError', {
                reason: detailError,
              })}
              onRetry={refreshDetail}
            />
          ) : detail === null ? null : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: space.lg }}>
              <div>
                <Typography.Title level={4}>{detail.document.title}</Typography.Title>
                <Typography.Text type="secondary">
                  {detail.document.mime_type}
                </Typography.Text>
              </div>

              <div>
                <Typography.Title level={5}>
                  {t('v3.namespace.pages.docs.versionsTitle')}
                </Typography.Title>
                <Table<DocumentVersionResponse>
                  rowKey="id"
                  size="small"
                  columns={versionColumns}
                  dataSource={detail.versions}
                  pagination={false}
                  scroll={{ x: 'max-content' }}
                />
              </div>

              {isAdmin && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
                  {versionUploadError !== null && (
                    <Alert type="error" showIcon message={versionUploadError} />
                  )}
                  <Space wrap>
                    <input
                      key={versionInputKey}
                      type="file"
                      aria-label={t('v3.namespace.pages.docs.uploadVersionFile')}
                      onChange={(event) => setVersionFile(event.target.files?.[0] ?? null)}
                    />
                    <Button loading={uploadingVersion} onClick={() => void handleUploadVersion()}>
                      {t('v3.namespace.pages.docs.uploadVersion')}
                    </Button>
                  </Space>
                </div>
              )}

              <div style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
                <Typography.Title level={5}>
                  {t('v3.namespace.pages.docs.tagsTitle')}
                </Typography.Title>
                <Select
                  mode="multiple"
                  disabled={!canEditTags}
                  aria-label={t('v3.namespace.pages.docs.tagsTitle')}
                  style={{ width: '100%' }}
                  value={selectedTags}
                  options={tagOptions}
                  onChange={(next) => setSelectedTags(next)}
                />
                {!isAdmin && (
                  <Alert
                    type="info"
                    showIcon
                    message={t('v3.namespace.pages.docs.tagsReadonlyAdmin')}
                  />
                )}
                {isAdmin && !tagsEnabled && (
                  <Alert
                    type="warning"
                    showIcon
                    message={t('v3.namespace.pages.docs.tagsReadonlyDisabled')}
                  />
                )}
                {canEditTags && (
                  <Space>
                    <Button loading={savingTags} onClick={() => void handleSaveTags()}>
                      {t('v3.namespace.pages.docs.saveTags')}
                    </Button>
                  </Space>
                )}
              </div>
            </div>
          )}
        </Drawer>
      )}
    </div>
  )
}
