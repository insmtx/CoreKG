import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Navigate, useLocation, useParams } from 'react-router-dom'
import { App } from 'antd'
import { useTranslation } from 'react-i18next'
import { getChatProject } from '@/api/v3/domains/chat-v3'
import { getGraph } from '@/api/v3/domains/graph'
import { PageState } from '../components/PageState'
import { pluginEntryPath, type PluginEntry } from '../plugins/catalog'
import { useNamespaceStore } from '../namespace/store'

export type NamespaceLegacySection = 'sources' | 'docs' | 'search'

function namespacePath(namespaceId: string, section: string): string {
  return `/namespaces/${encodeURIComponent(namespaceId)}/${section}`
}

function legacyEntryPath(namespaceId: string, section: PluginEntry | 'docs'): string {
  return section === 'docs'
    ? namespacePath(namespaceId, 'docs')
    : pluginEntryPath(namespaceId, section)
}

export function LegacyNamespaceRedirect({
  section,
  tab,
}: {
  section: PluginEntry | 'docs'
  tab?: string
}): ReactNode {
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const loaded = useNamespaceStore((state) => state.loaded)
  const currentId = useNamespaceStore((state) => state.currentId)
  const load = useNamespaceStore((state) => state.load)
  const [target, setTarget] = useState<string | null>(null)
  const notified = useRef(false)

  useEffect(() => {
    if (!loaded) {
      void load()
      return
    }
    if (currentId === null) {
      if (!notified.current) {
        notified.current = true
        message.info(t('v3.namespace.redirect.selectNamespace'))
      }
      setTarget('/namespaces')
      return
    }
    const suffix = tab === undefined ? '' : `?tab=${encodeURIComponent(tab)}`
    setTarget(legacyEntryPath(currentId, section) + suffix)
  }, [currentId, load, loaded, message, section, tab, t])

  if (target === null) return <PageState kind="loading" />
  return <Navigate replace to={target} />
}

export function LegacyNamespacePathRedirect({
  section,
  preserveQuery = false,
}: {
  section: NamespaceLegacySection
  preserveQuery?: boolean
}): ReactNode {
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const location = useLocation()
  const loaded = useNamespaceStore((state) => state.loaded)
  const currentId = useNamespaceStore((state) => state.currentId)
  const load = useNamespaceStore((state) => state.load)
  const [target, setTarget] = useState<string | null>(null)
  const notified = useRef(false)

  useEffect(() => {
    if (!loaded) {
      void load()
      return
    }
    if (currentId === null) {
      if (!notified.current) {
        notified.current = true
        message.info(t('v3.namespace.redirect.selectNamespace'))
      }
      setTarget('/namespaces')
      return
    }
    const query = preserveQuery ? location.search : ''
    setTarget(namespacePath(currentId, section) + query)
  }, [currentId, load, loaded, location.search, message, preserveQuery, section, t])

  if (target === null) return <PageState kind="loading" />
  return <Navigate replace to={target} />
}

export function LegacyHomeRedirect(): ReactNode {
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const loaded = useNamespaceStore((state) => state.loaded)
  const currentId = useNamespaceStore((state) => state.currentId)
  const load = useNamespaceStore((state) => state.load)
  const [target, setTarget] = useState<string | null>(null)
  const notified = useRef(false)

  useEffect(() => {
    if (!loaded) {
      void load()
      return
    }
    if (currentId === null) {
      if (!notified.current) {
        notified.current = true
        message.info(t('v3.namespace.redirect.selectNamespace'))
      }
      setTarget('/namespaces')
      return
    }
    setTarget(`${namespacePath(currentId, 'overview')}`)
  }, [currentId, load, loaded, message, t])

  if (target === null) return <PageState kind="loading" />
  return <Navigate replace to={target} />
}

export function LegacyProjectRedirect(): ReactNode {
  const { id = '' } = useParams<{ id: string }>()
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const loaded = useNamespaceStore((state) => state.loaded)
  const currentId = useNamespaceStore((state) => state.currentId)
  const load = useNamespaceStore((state) => state.load)
  const [target, setTarget] = useState<string | null>(null)
  const [projectState, setProjectState] = useState<
    { status: 'loading' } | { status: 'success'; namespaceId: string } | { status: 'failed' }
  >({ status: 'loading' })
  const notified = useRef(false)

  useEffect(() => {
    if (id === '') {
      setProjectState({ status: 'failed' })
      return
    }
    let cancelled = false
    setProjectState({ status: 'loading' })
    void getChatProject(id)
      .then((project) => {
        if (cancelled) return
        const namespaceId = project.namespace_ids[0]
        if (namespaceId !== undefined && namespaceId !== '') {
          setProjectState({ status: 'success', namespaceId })
        } else {
          setProjectState({ status: 'failed' })
        }
      })
      .catch(() => {
        if (!cancelled) setProjectState({ status: 'failed' })
      })
    return () => {
      cancelled = true
    }
  }, [id])

  useEffect(() => {
    if (!loaded) void load()
  }, [load, loaded])

  useEffect(() => {
    if (target !== null) return
    if (projectState.status === 'success') {
      setTarget(
        `/namespaces/${encodeURIComponent(projectState.namespaceId)}/search?tab=ask&project=${encodeURIComponent(id)}`,
      )
      return
    }
    if (projectState.status === 'loading' || !loaded) return
    if (currentId === null) {
      if (!notified.current) {
        notified.current = true
        message.info(t('v3.namespace.redirect.selectNamespace'))
      }
      setTarget('/namespaces')
      return
    }
    if (!notified.current) {
      notified.current = true
      message.warning(t('v3.namespace.redirect.projectNotFound'))
    }
    setTarget(`${namespacePath(currentId, 'search')}?tab=ask`)
  }, [currentId, id, loaded, message, projectState, t, target])

  if (target === null) return <PageState kind="loading" />
  return <Navigate replace to={target} />
}

export function LegacyGraphRedirect(): ReactNode {
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const location = useLocation()
  const loaded = useNamespaceStore((state) => state.loaded)
  const currentId = useNamespaceStore((state) => state.currentId)
  const load = useNamespaceStore((state) => state.load)
  const [target, setTarget] = useState<string | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailFailed, setDetailFailed] = useState(false)
  const notified = useRef(false)

  const graphId = new URLSearchParams(location.search).get('id')
  const isDetailPath =
    location.pathname === '/graph/detail' || location.pathname === '/graph/detail/'
  const needsResolve = isDetailPath && graphId !== null && graphId !== ''

  useEffect(() => {
    if (!loaded) void load()
  }, [load, loaded])

  useEffect(() => {
    if (!needsResolve || graphId === null) {
      setDetailLoading(false)
      setDetailFailed(false)
      return
    }
    let cancelled = false
    setDetailLoading(true)
    setDetailFailed(false)
    getGraph(graphId)
      .then((graph) => {
        if (cancelled) return
        setTarget(
          `/namespaces/${encodeURIComponent(graph.namespace_id)}/graph/detail${location.search}`,
        )
        setDetailLoading(false)
      })
      .catch(() => {
        if (cancelled) return
        setDetailLoading(false)
        setDetailFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [graphId, location.search, needsResolve])

  useEffect(() => {
    if (target !== null) return
    if (!loaded) return
    if (needsResolve && detailLoading) return
    if (needsResolve && !detailFailed) return
    if (currentId === null) {
      if (!notified.current) {
        notified.current = true
        message.info(t('v3.namespace.redirect.selectNamespace'))
      }
      setTarget('/namespaces')
      return
    }
    if (needsResolve && detailFailed) {
      if (!notified.current) {
        notified.current = true
        message.warning(t('v3.namespace.redirect.graphResolveFailed'))
      }
      setTarget(namespacePath(currentId, 'graph'))
      return
    }
    const suffix = location.pathname.replace(/^\/graph\/?/, '').replace(/\/$/, '')
    const suffixPath = suffix === '' ? '' : `/${suffix}`
    setTarget(`${namespacePath(currentId, 'graph')}${suffixPath}${location.search}`)
  }, [
    currentId,
    detailFailed,
    detailLoading,
    loaded,
    location.pathname,
    location.search,
    message,
    needsResolve,
    t,
    target,
  ])

  if (target === null) return <PageState kind="loading" />
  return <Navigate replace to={target} />
}
