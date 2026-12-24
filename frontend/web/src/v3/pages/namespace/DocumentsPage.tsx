import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { FolderOpenOutlined, InboxOutlined } from '@ant-design/icons'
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
  Upload,
} from 'antd'
import type { TableProps, UploadFile } from 'antd'
import type {
  DocumentResponse,
  DocumentVersionResponse,
} from '@corekg/contracts'
import { useTranslation } from 'react-i18next'
import { PageState } from '../../components/PageState'
import { space } from '../../design/tokens'
import { statusLabel } from '../../status'
import { DisabledPluginNotice } from '../../plugins/DisabledPluginNotice'
import { useNamespacePluginsStore } from '../../namespace/plugins'
import { useNamespaceStore } from '../../namespace/store'
import {
  deleteDocument,
  getDocument,
  getDocumentContent,
  getPreviewUrl,
  listDocumentPassages,
  listDocuments,
  switchCurrentVersion,
  uploadDocument,
  uploadDocumentVersion,
  type DocumentPassageItem,
} from '@/api/v3/domains/documents'
import { getDocumentTags, getTagTree, setDocumentTags } from '@/api/v3/domains/tags'

const PAGE_SIZE = 20
const TAGS_PLUGIN_KEY = 'document.tags'
const SOURCE_FILE_PLUGIN_KEY = 'source.file'
let folderUidSeed = 0

function reasonOf(caught: unknown, fallback: string): string {
  return caught instanceof Error && caught.message !== '' ? caught.message : fallback
}

interface PreviewTarget {
  passageId?: string
  blockId?: string
  page?: number
}

function matchesPreviewTarget(
  item: DocumentPassageItem,
  target: PreviewTarget | null,
): boolean {
  if (target === null) return false
  if (target.passageId !== undefined && target.passageId !== '') {
    return item.public_id === target.passageId
  }
  if (target.page !== undefined) {
    if (item.page_start === null) return false
    const end = item.page_end ?? item.page_start
    return target.page >= item.page_start && target.page <= end
  }
  return false
}

function isRowRangePassage(item: DocumentPassageItem): boolean {
  return (
    Array.isArray(item.heading_path) &&
    item.heading_path.some((entry) => /^行 \d+/.test(entry))
  )
}

function rowRangeLabel(item: DocumentPassageItem): string {
  if (!Array.isArray(item.heading_path)) return '-'
  const rowEntry = [...item.heading_path].reverse().find((entry) => /^行 \d+/.test(entry))
  return rowEntry ?? '-'
}

function pageRangeLabel(item: DocumentPassageItem): string {
  if (item.page_start === null) return '-'
  if (item.page_end === null || item.page_end === item.page_start) {
    return String(item.page_start)
  }
  return `${item.page_start}–${item.page_end}`
}

function hasPendingStatus(versions: DocumentVersionResponse[]): boolean {
  return versions.some(
    (version) =>
      version.parse_status === 'uploaded' ||
      version.parse_status === 'parsing' ||
      version.index_status === 'pending' ||
      version.index_status === 'indexing',
  )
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
  const locateVersion = searchParams.get('version') ?? ''
  const locatePassage = searchParams.get('passage') ?? ''
  const locateBlock = searchParams.get('block') ?? ''
  const locatePageRaw = searchParams.get('page') ?? ''
  const locatePage = /^\d+$/.test(locatePageRaw) ? Number(locatePageRaw) : undefined

  const namespace = useNamespaceStore((state) =>
    state.namespaces.find((item) => item.id === id),
  )
  const isAdmin = namespace?.is_admin === true
  const pluginEntry = useNamespacePluginsStore((state) => state.entries[id])
  const loadPlugins = useNamespacePluginsStore((state) => state.load)
  const pluginsLoaded = pluginEntry?.loaded === true && pluginEntry.error === null
  const sourceFilePlugin = pluginEntry?.items.find((item) => item.key === SOURCE_FILE_PLUGIN_KEY)
  const sourceFileEnabled = pluginsLoaded && sourceFilePlugin?.enabled === true

  const [items, setItems] = useState<DocumentResponse[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [listError, setListError] = useState<string | null>(null)
  const [listToken, setListToken] = useState(0)
  const [searchInput, setSearchInput] = useState(qParam)

  const [uploadOpen, setUploadOpen] = useState(false)
  const [uploadFiles, setUploadFiles] = useState<UploadFile[]>([])
  const [uploadTitle, setUploadTitle] = useState('')
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number } | null>(
    null,
  )
  const folderInputRef = useRef<HTMLInputElement>(null)
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 })
  const dragState = useRef<{
    startX: number
    startY: number
    originX: number
    originY: number
  } | null>(null)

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

  const [previewVersion, setPreviewVersion] = useState<DocumentVersionResponse | null>(null)
  const [previewItems, setPreviewItems] = useState<DocumentPassageItem[]>([])
  const [previewCursor, setPreviewCursor] = useState<string | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [previewLoadingMore, setPreviewLoadingMore] = useState(false)
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(null)
  const openedLocateKey = useRef<string | null>(null)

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

  useEffect(() => {
    if (id === '' || docParam === null || docParam === '' || detail === null) return
    if (!hasPendingStatus(detail.versions)) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      void getDocument(docParam)
        .then((res) => {
          if (cancelled) return
          setDetail(res)
          if (!hasPendingStatus(res.versions)) refreshList()
        })
        .catch(() => {
          if (!cancelled) {
            // Transient polling failures leave the drawer usable; the next timer retries.
          }
        })
    }, 2500)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [detail, docParam, id, refreshList])

  const setDocParam = (docId: string | null) => {
    const next = new URLSearchParams(searchParams)
    if (docId === null) next.delete('doc')
    else next.set('doc', docId)
    setSearchParams(next)
  }

  const openUpload = () => {
    if (!sourceFileEnabled) return
    setUploadFiles([])
    setUploadTitle('')
    setUploadError(null)
    setUploadProgress(null)
    setDragOffset({ x: 0, y: 0 })
    setUploadOpen(true)
  }

  useEffect(() => {
    if (!pluginsLoaded) return
    if (!sourceFileEnabled && uploadOpen) setUploadOpen(false)
  }, [pluginsLoaded, sourceFileEnabled, uploadOpen])

  useEffect(() => {
    if (searchParams.get('upload') !== '1') return
    if (!pluginsLoaded) return
    const next = new URLSearchParams(searchParams)
    next.delete('upload')
    if (isAdmin && sourceFileEnabled) {
      next.delete('doc')
      setUploadFiles([])
      setUploadTitle('')
      setUploadError(null)
      setUploadProgress(null)
      setDragOffset({ x: 0, y: 0 })
      setUploadOpen(true)
    }
    setSearchParams(next, { replace: true })
  }, [isAdmin, pluginsLoaded, searchParams, setSearchParams, sourceFileEnabled])

  const startDrag = (clientX: number, clientY: number) => {
    dragState.current = {
      startX: clientX,
      startY: clientY,
      originX: dragOffset.x,
      originY: dragOffset.y,
    }
    const onMove = (event: PointerEvent) => {
      const state = dragState.current
      if (state === null) return
      setDragOffset({
        x: state.originX + event.clientX - state.startX,
        y: state.originY + event.clientY - state.startY,
      })
    }
    const onUp = () => {
      dragState.current = null
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const appendFolderFiles = (fileList: FileList | null) => {
    if (fileList === null) return
    const added: UploadFile[] = Array.from(fileList).map((file) => {
      folderUidSeed += 1
      const uid = `folder-${folderUidSeed}`
      // File.lastModifiedDate is a read-only accessor in real browsers (Chrome/Edge
      // throw on assignment), so only attach the non-standard antd uid property.
      const originFileObj = Object.assign(file, { uid }) as NonNullable<
        UploadFile['originFileObj']
      >
      return {
        uid,
        name: file.webkitRelativePath || file.name,
        size: file.size,
        originFileObj,
      }
    })
    setUploadFiles((prev) => [...prev, ...added])
  }

  const submitUpload = async () => {
    if (!sourceFileEnabled) return
    const files = uploadFiles.filter(
      (item): item is UploadFile & { originFileObj: NonNullable<UploadFile['originFileObj']> } =>
        item.originFileObj !== undefined,
    )
    if (files.length === 0) {
      setUploadError(t('v3.namespace.pages.docs.fileRequired'))
      return
    }
    const title =
      files.length === 1 && uploadTitle.trim() !== '' ? uploadTitle.trim() : undefined
    setUploading(true)
    setUploadError(null)
    setUploadProgress({ done: 0, total: files.length })
    const failed: UploadFile[] = []
    const reasons: string[] = []
    let succeeded = 0
    let completed = 0
    let nextIndex = 0
    const worker = async () => {
      while (nextIndex < files.length) {
        const index = nextIndex
        nextIndex += 1
        const item = files[index]
        if (item === undefined) break
        try {
          await uploadDocument(id, item.originFileObj, { title })
          succeeded += 1
        } catch (caught) {
          failed.push(item)
          reasons.push(`${item.name}：${reasonOf(caught, '')}`)
        } finally {
          completed += 1
          setUploadProgress({ done: completed, total: files.length })
        }
      }
    }
    const concurrency = Math.min(4, files.length)
    await Promise.all(Array.from({ length: concurrency }, () => worker()))
    setUploading(false)
    setUploadProgress(null)
    if (succeeded > 0) refreshList()
    if (failed.length === 0) {
      message.success(
        files.length === 1
          ? t('v3.namespace.pages.docs.uploaded')
          : t('v3.namespace.pages.docs.uploadedMany', { count: succeeded }),
      )
      setUploadOpen(false)
      return
    }
    setUploadFiles(failed)
    setUploadError(
      succeeded === 0
        ? t('v3.namespace.pages.docs.uploadFailed', { reason: reasons.join('；') })
        : t('v3.namespace.pages.docs.partialUploadFailed', {
            success: succeeded,
            failed: failed.length,
            reason: reasons.join('；'),
          }),
    )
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

  const openOriginalVersion = async (versionNo: number, page?: number) => {
    if (docParam === null) return
    // Open the tab inside the click gesture so popup blockers allow it while the
    // signed URL / file content is fetched asynchronously.
    const previewTab = window.open('', '_blank')
    let blobUrl: string | null = null
    try {
      const res = await getPreviewUrl(docParam, versionNo)
      let targetUrl = res.url
      if (!/^https?:\/\//i.test(targetUrl)) {
        // Local storage returns file:// URLs that browsers refuse to open from
        // an http(s) page; stream the version through the authenticated API.
        const blob = await getDocumentContent(docParam, versionNo)
        blobUrl = URL.createObjectURL(blob)
        targetUrl = blobUrl
      }
      if (
        page !== undefined &&
        previewVersion?.mime_type === 'application/pdf' &&
        !targetUrl.includes('#')
      ) {
        targetUrl = `${targetUrl}#page=${page}`
      }
      if (previewTab !== null && previewTab !== undefined) {
        previewTab.opener = null
        previewTab.location.href = targetUrl
      } else {
        window.open(targetUrl, '_blank', 'noopener,noreferrer')
      }
      if (blobUrl !== null) {
        const urlToRevoke = blobUrl
        window.setTimeout(() => URL.revokeObjectURL(urlToRevoke), 60_000)
      }
    } catch (caught) {
      previewTab?.close()
      if (blobUrl !== null) URL.revokeObjectURL(blobUrl)
      message.error(
        t('v3.namespace.pages.docs.previewFailed', {
          reason: reasonOf(caught, ''),
        }),
      )
    }
  }

  const loadPreviewPassages = useCallback(async (
    version: DocumentVersionResponse,
    cursor: string | undefined,
    append: boolean,
    target: PreviewTarget | null = null,
  ) => {
    if (docParam === null) return
    if (append) setPreviewLoadingMore(true)
    else {
      setPreviewLoading(true)
      setPreviewError(null)
    }
    try {
      if (append) {
        const res = await listDocumentPassages(docParam, {
          version_id: version.id,
          limit: 100,
          ...(cursor === undefined ? {} : { cursor }),
        })
        setPreviewItems((prev) => [...prev, ...res.items])
        setPreviewCursor(res.next_cursor)
        return
      }
      const collected: DocumentPassageItem[] = []
      let next: string | null = null
      let currentCursor: string | undefined
      const maxPages = target?.passageId !== undefined ? 20 : 1
      for (let pageNo = 0; pageNo < maxPages; pageNo += 1) {
        const res = await listDocumentPassages(docParam, {
          version_id: version.id,
          limit: 100,
          ...(currentCursor === undefined ? {} : { cursor: currentCursor }),
        })
        collected.push(...res.items)
        next = res.next_cursor
        if (
          target?.passageId !== undefined &&
          res.items.some((item) => item.public_id === target.passageId)
        ) {
          break
        }
        if (next === null) break
        currentCursor = next
      }
      setPreviewItems(collected)
      setPreviewCursor(next)
    } catch (caught) {
      if (append) {
        message.error(t('v3.namespace.pages.docs.previewFailed', { reason: reasonOf(caught, '') }))
      } else {
        setPreviewItems([])
        setPreviewCursor(null)
        setPreviewError(reasonOf(caught, ''))
      }
    } finally {
      if (append) setPreviewLoadingMore(false)
      else setPreviewLoading(false)
    }
  }, [docParam, message, t])

  const openPreview = (version: DocumentVersionResponse) => {
    setPreviewTarget(null)
    setPreviewVersion(version)
    setPreviewItems([])
    setPreviewCursor(null)
    setPreviewError(null)
    setPreviewLoading(true)
    void loadPreviewPassages(version, undefined, false)
  }

  const closePreview = () => {
    setPreviewVersion(null)
    setPreviewItems([])
    setPreviewCursor(null)
    setPreviewError(null)
    setPreviewTarget(null)
    if (locateVersion !== '' || locatePassage !== '' || locateBlock !== '' || locatePageRaw !== '') {
      const next = new URLSearchParams(searchParams)
      for (const key of ['version', 'passage', 'block', 'page']) next.delete(key)
      setSearchParams(next, { replace: true })
    }
  }

  useEffect(() => {
    if (id === '' || docParam === null || docParam === '' || detail === null) return
    if (locateVersion === '' && locatePassage === '') return
    const key = `${docParam}:${locateVersion}:${locatePassage}:${locateBlock}:${locatePageRaw}`
    if (openedLocateKey.current === key) return
    const version =
      locateVersion !== ''
        ? detail.versions.find(
            (candidate) =>
              candidate.id === locateVersion ||
              String(candidate.version_no) === locateVersion,
          )
        : detail.versions.find(
            (candidate) => String(candidate.id) === String(detail.document.current_version_id),
          ) ?? detail.versions[0]
    if (version === undefined) return
    openedLocateKey.current = key
    const target: PreviewTarget = {
      ...(locatePassage !== '' ? { passageId: locatePassage } : {}),
      ...(locateBlock !== '' ? { blockId: locateBlock } : {}),
      ...(locatePage !== undefined ? { page: locatePage } : {}),
    }
    setPreviewTarget(target)
    setPreviewVersion(version)
    setPreviewItems([])
    setPreviewCursor(null)
    setPreviewError(null)
    setPreviewLoading(true)
    void loadPreviewPassages(version, undefined, false, target)
  }, [
    detail,
    docParam,
    id,
    locateVersion,
    locatePassage,
    locateBlock,
    locatePage,
    locatePageRaw,
    loadPreviewPassages,
  ])

  useEffect(() => {
    if (previewVersion === null || previewTarget === null) return
    const targetItem = previewItems.find((item) =>
      matchesPreviewTarget(item, previewTarget),
    )
    if (targetItem === undefined) return
    const element = document.querySelector<HTMLElement>(
      `[data-passage-id="${targetItem.public_id}"]`,
    )
    if (element !== null && typeof element.scrollIntoView === 'function') {
      element.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
  }, [previewItems, previewVersion, previewTarget])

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
      closePreview()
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
      render: (_: unknown, row: DocumentResponse) => statusLabel(row.status),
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
    {
      title: t('v3.namespace.pages.docs.columnParseStatus'),
      dataIndex: 'parse_status',
      key: 'parse_status',
      render: (value: string) => <Tag>{statusLabel(value)}</Tag>,
    },
    {
      title: t('v3.namespace.pages.docs.columnIndexStatus'),
      dataIndex: 'index_status',
      key: 'index_status',
      render: (value: string) => <Tag>{statusLabel(value)}</Tag>,
    },
    {
      title: t('v3.namespace.pages.docs.columnVersionStatus'),
      key: 'status',
      render: (_: unknown, row: DocumentVersionResponse) => <Tag>{statusLabel(row.status)}</Tag>,
    },
    {
      title: t('v3.namespace.pages.docs.columnActions'),
      key: 'actions',
      render: (_: unknown, row: DocumentVersionResponse) => (
        <Space>
          <Button type="link" size="small" onClick={() => openPreview(row)}>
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

  const locatedPreviewItem =
    previewTarget === null
      ? undefined
      : previewItems.find((item) => matchesPreviewTarget(item, previewTarget))
  const isEmpty = !loading && listError === null && items.length === 0

  return (
    <div className="v3-page">
      <div className="v3-page-header">
        <div>
          <Typography.Title level={3}>{t('v3.namespace.pages.docs.title')}</Typography.Title>
          <p className="v3-page-subtitle">{t('v3.namespace.pages.docs.subtitle')}</p>
        </div>
        <div className="v3-page-actions">
          {isAdmin && sourceFileEnabled && !isEmpty && (
            <Button type="primary" onClick={openUpload}>
              {t('v3.namespace.pages.docs.upload')}
            </Button>
          )}
        </div>
      </div>

      {pluginsLoaded && !sourceFileEnabled && (
        <div style={{ marginBottom: space.md }}>
          <DisabledPluginNotice namespaceId={id} pluginKey={SOURCE_FILE_PLUGIN_KEY} />
        </div>
      )}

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
            isAdmin && sourceFileEnabled ? (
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
          centered
          width={720}
          maskClosable={!uploading}
          closable={!uploading}
          styles={{
            content: {
              transform: `translate(${dragOffset.x}px, ${dragOffset.y}px)`,
            },
          }}
          title={
            <div
              className="cursor-move select-none"
              onPointerDown={(event) => {
                if (event.button !== 0) return
                event.preventDefault()
                startDrag(event.clientX, event.clientY)
              }}
            >
              {t('v3.namespace.pages.docs.uploadTitle')}
            </div>
          }
          okText={t('v3.namespace.pages.docs.uploadOk')}
          cancelText={t('v3.namespace.pages.docs.cancel')}
          confirmLoading={uploading}
          onOk={() => void submitUpload()}
          onCancel={() => {
            if (!uploading) setUploadOpen(false)
          }}
        >
          {uploadError !== null && (
            <Alert
              type="error"
              showIcon
              message={uploadError}
              style={{ marginBottom: space.md }}
            />
          )}
          {uploading && uploadProgress !== null && (
            <Alert
              type="info"
              showIcon
              message={t('v3.namespace.pages.docs.uploadProgress', {
                done: uploadProgress.done,
                total: uploadProgress.total,
              })}
              style={{ marginBottom: space.md }}
            />
          )}
          <Form layout="vertical">
            <Form.Item label={t('v3.namespace.pages.docs.fileLabel')} required>
              <Upload.Dragger
                multiple
                disabled={uploading}
                fileList={uploadFiles}
                beforeUpload={() => false}
                onChange={({ fileList }) => setUploadFiles(fileList)}
                className="rounded-lg [&_.ant-upload-drag]:!min-h-[200px] [&_.ant-upload-drag]:!rounded-lg [&_.ant-upload-drag]:!border-[var(--color-border)] [&_.ant-upload-drag]:!bg-[var(--color-bg-page)] hover:[&_.ant-upload-drag]:!border-[var(--color-primary)] [&_.ant-upload-list]:max-h-[220px] [&_.ant-upload-list]:overflow-y-auto"
              >
                <div className="flex flex-col items-center justify-center gap-2 py-8">
                  <InboxOutlined className="text-[40px] text-[var(--color-primary)]" />
                  <span className="text-body font-medium text-[var(--color-text-primary)]">
                    {t('v3.namespace.pages.docs.dropHint')}
                  </span>
                  <span className="text-small text-[var(--color-text-tertiary)]">
                    {t('v3.namespace.pages.docs.dropHintSecondary')}
                  </span>
                  <Button
                    icon={<FolderOpenOutlined />}
                    disabled={uploading}
                    onClick={(event) => {
                      event.stopPropagation()
                      folderInputRef.current?.click()
                    }}
                  >
                    {t('v3.namespace.pages.docs.selectFolder')}
                  </Button>
                </div>
              </Upload.Dragger>
              <input
                ref={folderInputRef}
                type="file"
                multiple
                hidden
                aria-label={t('v3.namespace.pages.docs.selectFolder')}
                {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
                onChange={(event) => {
                  appendFolderFiles(event.target.files)
                  event.target.value = ''
                }}
              />
            </Form.Item>
            {uploadFiles.length > 1 ? (
              <Typography.Text type="secondary">
                {t('v3.namespace.pages.docs.multipleTitleHint')}
              </Typography.Text>
            ) : (
              <Form.Item label={t('v3.namespace.pages.docs.titleLabel')}>
                <Input
                  aria-label={t('v3.namespace.pages.docs.titleLabel')}
                  placeholder={t('v3.namespace.pages.docs.titlePlaceholder')}
                  maxLength={200}
                  value={uploadTitle}
                  onChange={(event) => setUploadTitle(event.target.value)}
                />
              </Form.Item>
            )}
          </Form>
        </Modal>
      )}

      {previewVersion !== null && (
        <Modal
          open
          centered
          width={820}
          title={t('v3.namespace.pages.docs.previewTitle')}
          onCancel={closePreview}
          footer={[
            <Button
              key="original"
              onClick={() =>
                void openOriginalVersion(previewVersion.version_no, previewTarget?.page)
              }
            >
              {t('v3.namespace.pages.docs.previewOpenOriginal')}
            </Button>,
            <Button key="close" type="primary" onClick={closePreview}>
              {t('v3.namespace.pages.docs.close')}
            </Button>,
          ]}
        >
          {previewTarget !== null && (
            <Alert
              type="info"
              showIcon
              style={{ marginBottom: space.sm }}
              message={
                locatedPreviewItem !== undefined && isRowRangePassage(locatedPreviewItem)
                  ? t('v3.namespace.pages.docs.previewLocateMessageRow', {
                      location: rowRangeLabel(locatedPreviewItem),
                      block: previewTarget.blockId ?? '-',
                    })
                  : t('v3.namespace.pages.docs.previewLocateMessage', {
                      page:
                        previewTarget.page ??
                        (locatedPreviewItem === undefined
                          ? '-'
                          : pageRangeLabel(locatedPreviewItem)),
                      block: previewTarget.blockId ?? '-',
                    })
              }
              {...(locatedPreviewItem?.heading_path !== undefined &&
              locatedPreviewItem.heading_path.length > 0
                ? {
                    description: t('v3.namespace.pages.docs.previewHeadingPath', {
                      path: locatedPreviewItem.heading_path.join(' / '),
                    }),
                  }
                : {})}
            />
          )}
          {previewLoading ? (
            <PageState kind="loading" rows={3} />
          ) : previewError !== null ? (
            <Alert type="error" showIcon message={previewError} />
          ) : previewItems.length === 0 ? (
            <Typography.Text type="secondary">
              {t('v3.namespace.pages.docs.previewEmpty')}
            </Typography.Text>
          ) : (
            <div style={{ maxHeight: '60vh', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: space.sm }}>
              {previewItems.map((item) => {
                const isTarget = matchesPreviewTarget(item, previewTarget)
                return (
                  <div
                    key={item.public_id}
                    data-passage-id={item.public_id}
                    style={{
                      border: isTarget
                        ? '2px solid var(--color-primary)'
                        : '1px solid var(--color-border)',
                      borderRadius: 8,
                      padding: space.md,
                      ...(isTarget ? { background: 'var(--color-bg-page)' } : {}),
                    }}
                  >
                    <Space size="small" wrap style={{ marginBottom: space.xs }}>
                      <Typography.Text type="secondary">
                        #{item.section_no}
                        {item.page_start !== null && !isRowRangePassage(item)
                          ? ` · ${t('v3.namespace.pages.docs.previewPage', { page: pageRangeLabel(item) })}`
                          : ''}
                      </Typography.Text>
                      {item.heading_path !== undefined && item.heading_path.length > 0 && (
                        <Typography.Text type="secondary">
                          {item.heading_path.join(' / ')}
                        </Typography.Text>
                      )}
                      {isTarget && (
                        <Tag color="blue">
                          {t('v3.namespace.pages.docs.previewMatchTag')}
                        </Tag>
                      )}
                    </Space>
                    <Typography.Paragraph style={{ marginBottom: 0, whiteSpace: 'pre-wrap' }}>
                      {item.content}
                    </Typography.Paragraph>
                  </div>
                )
              })}
              {previewCursor !== null && (
                <Button
                  loading={previewLoadingMore}
                  onClick={() => void loadPreviewPassages(previewVersion, previewCursor, true)}
                >
                  {t('v3.namespace.pages.docs.previewLoadMore')}
                </Button>
              )}
            </div>
          )}
        </Modal>
      )}

      {docParam !== null && docParam !== '' && (
        <Drawer
          open
          size="large"
          title={t('v3.namespace.pages.docs.detailTitle')}
          onClose={() => {
            closePreview()
            setDocParam(null)
          }}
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
                <Space align="center" style={{ marginBottom: space.xs }}>
                  <Typography.Title level={5} style={{ margin: 0 }}>
                    {t('v3.namespace.pages.docs.versionsTitle')}
                  </Typography.Title>
                  <Button size="small" loading={detailLoading} onClick={refreshDetail}>
                    {t('v3.namespace.pages.docs.refreshStatus')}
                  </Button>
                </Space>
                <Table<DocumentVersionResponse>
                  rowKey="id"
                  size="small"
                  columns={versionColumns}
                  dataSource={detail.versions}
                  pagination={false}
                  scroll={{ x: 'max-content' }}
                />
              </div>

              {isAdmin && sourceFileEnabled && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
                  {versionUploadError !== null && (
                    <Alert type="error" showIcon message={versionUploadError} />
                  )}
                  <Space wrap>
                    <Upload
                      key={versionInputKey}
                      showUploadList={false}
                      disabled={uploadingVersion}
                      aria-label={t('v3.namespace.pages.docs.uploadVersionFile')}
                      beforeUpload={(file) => {
                        setVersionFile(file)
                        return false
                      }}
                    >
                      <Button disabled={uploadingVersion}>
                        {t('v3.namespace.pages.docs.uploadVersionFile')}
                      </Button>
                    </Upload>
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
