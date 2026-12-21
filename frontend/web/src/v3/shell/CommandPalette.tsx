import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useMatch, useNavigate } from 'react-router-dom'
import { Button, Input, Modal, Spin, Typography } from 'antd'
import { SearchOutlined } from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import { listDocuments } from '@/api/v3/domains/documents'
import { useNamespacePluginsStore } from '../namespace/plugins'
import { useNamespaceStore } from '../namespace/store'
import { sidebarSections } from './navigation'

interface PaletteItem {
  key: string
  label: string
  path: string
  secondary?: string
}

interface PaletteDoc {
  id: string
  title: string
  mime_type: string
}

const DOCS_DEBOUNCE_MS = 200

function reasonOf(caught: unknown, fallback: string): string {
  return caught instanceof Error && caught.message !== '' ? caught.message : fallback
}

function shortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id
}

export function CommandPalette(props: { open: boolean; onClose: () => void }): ReactNode {
  const { open, onClose } = props
  const { t } = useTranslation('pages')
  const navigate = useNavigate()
  const namespaces = useNamespaceStore((state) => state.namespaces)
  const currentId = useNamespaceStore((state) => state.currentId)
  const nestedMatch = useMatch('/namespaces/:id/*')
  const rootMatch = useMatch('/namespaces/:id')
  const routeNamespaceId = nestedMatch?.params.id ?? rootMatch?.params.id ?? ''
  const namespaceId = routeNamespaceId !== '' ? routeNamespaceId : (currentId ?? '')
  const entry = useNamespacePluginsStore((state) =>
    namespaceId === '' ? undefined : state.entries[namespaceId],
  )
  const loadPlugins = useNamespacePluginsStore((state) => state.load)
  const [keyword, setKeyword] = useState('')
  const [docs, setDocs] = useState<PaletteDoc[]>([])
  const [docsLoading, setDocsLoading] = useState(false)
  const [docsError, setDocsError] = useState<string | null>(null)
  const [docsRetryToken, setDocsRetryToken] = useState(0)
  const [activeIndex, setActiveIndex] = useState(-1)
  const docsSeq = useRef(0)
  const retryImmediate = useRef(false)
  const listRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) {
      setKeyword('')
      setDocs([])
      setDocsLoading(false)
      setDocsError(null)
      setActiveIndex(-1)
      docsSeq.current += 1
    }
  }, [open])

  useEffect(() => {
    if (!open || namespaceId === '') return
    if (entry === undefined || (!entry.loaded && !entry.loading)) {
      void loadPlugins(namespaceId)
    }
  }, [entry, loadPlugins, namespaceId, open])

  const pageItems = useMemo<PaletteItem[]>(() => {
    if (namespaceId === '') return []
    const isAdmin =
      namespaces.find((item) => item.id === namespaceId)?.is_admin === true
    const pluginsFailed = entry?.error !== null && entry?.error !== undefined
    const sections = sidebarSections({
      namespaceId,
      isAdmin,
      plugins: entry?.loaded === true && !pluginsFailed ? entry.items : undefined,
      pluginsFailed,
    })
    return sections.flatMap((section) =>
      section.items.map((item) => ({
        key: `page:${item.id}`,
        label: t(item.labelKey),
        path: item.path,
      })),
    )
  }, [entry, namespaceId, namespaces, t])

  const namespaceItems = useMemo<PaletteItem[]>(
    () =>
      namespaces.map((item) => ({
        key: `namespace:${item.id}`,
        label: item.name,
        path: `/namespaces/${encodeURIComponent(item.id)}/overview`,
      })),
    [namespaces],
  )

  const needle = keyword.trim().toLowerCase()
  const trimmedKeyword = keyword.trim()

  useEffect(() => {
    if (!open || namespaceId === '' || trimmedKeyword === '') {
      docsSeq.current += 1
      setDocs([])
      setDocsLoading(false)
      setDocsError(null)
      return
    }
    const seq = docsSeq.current + 1
    docsSeq.current = seq
    let cancelled = false
    const immediate = retryImmediate.current
    retryImmediate.current = false
    setDocs([])
    setDocsLoading(true)
    setDocsError(null)
    const timer = window.setTimeout(
      () => {
        void listDocuments(namespaceId, { q: trimmedKeyword, limit: 8 })
          .then((res) => {
            if (cancelled || seq !== docsSeq.current) return
            setDocs(
              res.items.map((item) => ({
                id: item.id,
                title: item.title,
                mime_type: item.mime_type,
              })),
            )
          })
          .catch((caught: unknown) => {
            if (cancelled || seq !== docsSeq.current) return
            setDocs([])
            setDocsError(
              reasonOf(caught, t('v3.namespace.palette.unknownError')),
            )
          })
          .finally(() => {
            if (!cancelled && seq === docsSeq.current) setDocsLoading(false)
          })
      },
      immediate ? 0 : DOCS_DEBOUNCE_MS,
    )
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      if (docsSeq.current === seq) docsSeq.current += 1
    }
  }, [docsRetryToken, namespaceId, open, t, trimmedKeyword])

  const filteredPages = useMemo(
    () =>
      pageItems.filter(
        (item) => needle === '' || item.label.toLowerCase().includes(needle),
      ),
    [needle, pageItems],
  )
  const filteredNamespaces = useMemo(
    () =>
      namespaceItems.filter(
        (item) => needle === '' || item.label.toLowerCase().includes(needle),
      ),
    [needle, namespaceItems],
  )

  const docsActive = namespaceId !== '' && needle !== ''
  const docItems = useMemo<PaletteItem[]>(() => {
    if (!docsActive) return []
    return docs.map((doc) => {
      const title = doc.title.trim() === '' ? doc.id : doc.title
      const secondary =
        doc.mime_type.trim() === ''
          ? shortId(doc.id)
          : `${shortId(doc.id)} · ${doc.mime_type}`
      return {
        key: `doc:${doc.id}`,
        label: title,
        secondary,
        path: `/namespaces/${encodeURIComponent(namespaceId)}/docs?doc=${encodeURIComponent(doc.id)}`,
      }
    })
  }, [docs, docsActive, namespaceId])

  const selectableItems = useMemo(
    () => [...filteredPages, ...filteredNamespaces, ...docItems],
    [docItems, filteredNamespaces, filteredPages],
  )
  const itemSignature = selectableItems.map((item) => item.key).join('|')

  useEffect(() => {
    setActiveIndex(selectableItems.length > 0 ? 0 : -1)
    // Reset selection whenever the keyword or visible item set changes.
  }, [itemSignature, keyword, selectableItems.length])

  useEffect(() => {
    if (!open || activeIndex < 0) return
    const active = listRef.current?.querySelector<HTMLElement>(
      '[role="option"][aria-selected="true"]',
    )
    active?.scrollIntoView?.({ block: 'nearest' })
  }, [activeIndex, open])

  function close() {
    setKeyword('')
    setActiveIndex(-1)
    onClose()
  }

  function go(path: string) {
    close()
    navigate(path)
  }

  function selectIndex(index: number) {
    setActiveIndex(index)
  }

  function onInputKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (selectableItems.length === 0) return
      setActiveIndex((previous) =>
        previous < 0 ? 0 : (previous + 1) % selectableItems.length,
      )
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (selectableItems.length === 0) return
      setActiveIndex((previous) =>
        previous <= 0 ? selectableItems.length - 1 : previous - 1,
      )
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      if (activeIndex < 0) return
      const item = selectableItems[activeIndex]
      if (item !== undefined) go(item.path)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      close()
    }
  }

  function prepareRetry() {
    retryImmediate.current = true
    setDocsRetryToken((value) => value + 1)
  }

  function renderItem(item: PaletteItem, index: number) {
    const active = index === activeIndex
    return (
      <button
        key={item.key}
        id={`v3-command-option-${index}`}
        type="button"
        role="option"
        aria-selected={active}
        className={`v3-command-item${active ? ' is-active' : ''}`}
        onMouseEnter={() => selectIndex(index)}
        onClick={() => go(item.path)}
      >
        <span>{item.label}</span>
        {item.secondary !== undefined && (
          <span className="v3-command-item-secondary">{item.secondary}</span>
        )}
      </button>
    )
  }

  function renderGroup(title: string, items: PaletteItem[], offset: number) {
    if (items.length === 0) return null
    return (
      <div className="v3-command-group">
        <Typography.Text strong className="v3-command-group-title">
          {title}
        </Typography.Text>
        <div className="v3-command-items">
          {items.map((item, index) => renderItem(item, offset + index))}
        </div>
      </div>
    )
  }

  const hasBaseMatches = filteredPages.length > 0 || filteredNamespaces.length > 0
  const docsEmpty =
    docsActive && !docsLoading && docsError === null && docItems.length === 0
  const allEmpty = !hasBaseMatches && (!docsActive || docsEmpty)
  const docsOffset = filteredPages.length + filteredNamespaces.length

  return (
    <Modal
      open={open}
      onCancel={close}
      footer={null}
      title={t('v3.namespace.palette.title')}
      destroyOnHidden
      width={520}
    >
      <Input
        autoFocus
        aria-label={t('v3.namespace.palette.inputLabel')}
        aria-controls="v3-command-listbox"
        aria-autocomplete="list"
        aria-activedescendant={
          activeIndex >= 0 ? `v3-command-option-${activeIndex}` : undefined
        }
        placeholder={t('v3.namespace.palette.placeholder')}
        prefix={<SearchOutlined />}
        value={keyword}
        onChange={(event) => setKeyword(event.target.value)}
        onKeyDown={onInputKeyDown}
        allowClear
      />
      <Typography.Text type="secondary" className="v3-command-hint">
        {t('v3.namespace.palette.shortcutHint')}
      </Typography.Text>
      <div
        className="v3-command-list"
        role="listbox"
        id="v3-command-listbox"
        aria-label={t('v3.namespace.palette.title')}
        ref={listRef}
      >
        {allEmpty && (
          <Typography.Text type="secondary">
            {t('v3.namespace.palette.empty')}
          </Typography.Text>
        )}
        {renderGroup(
          t('v3.namespace.palette.sections'),
          filteredPages,
          0,
        )}
        {renderGroup(
          t('v3.namespace.palette.namespaces'),
          filteredNamespaces,
          filteredPages.length,
        )}
        {docsActive && (
          <div className="v3-command-group">
            <Typography.Text strong className="v3-command-group-title">
              {t('v3.namespace.palette.documents')}
            </Typography.Text>
            <div className="v3-command-items">
              {docsLoading ? (
                <div className="v3-command-status" role="status">
                  <Spin size="small" />
                  <Typography.Text type="secondary">
                    {t('v3.namespace.palette.searching')}
                  </Typography.Text>
                </div>
              ) : docsError !== null ? (
                <div className="v3-command-status">
                  <Typography.Text type="danger">
                    {t('v3.namespace.palette.searchingError', {
                      reason: docsError,
                    })}
                  </Typography.Text>
                  <Button size="small" type="link" onClick={prepareRetry}>
                    {t('v3.namespace.palette.retry')}
                  </Button>
                </div>
              ) : docItems.length > 0 ? (
                docItems.map((item, index) => renderItem(item, docsOffset + index))
              ) : (
                <Typography.Text type="secondary">
                  {t('v3.namespace.palette.noDocuments')}
                </Typography.Text>
              )}
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}
