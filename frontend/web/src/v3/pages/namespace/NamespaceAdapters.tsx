import type { ReactNode } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { Tabs } from 'antd'
import { useTranslation } from 'react-i18next'
import TagGroup from '@/pages/settings/TagGroup'
import Tag from '@/pages/settings/Tag'
import Synonym from '@/pages/settings/Synonym'
import IndustryTerm from '@/pages/settings/IndustryTerm'
import DocsPage from '@/pages/app/docs'
import HomePage from '@/pages/app/home'
import SearchPage from '@/pages/app/home/search'
import { GraphListPage } from '@/v3/pages/graph/GraphListPage'
import { GraphDetailPage } from '@/v3/pages/graph/GraphDetailPage'
import { GraphEditPage } from '@/v3/pages/graph/GraphEditPage'
import { SearchRelationshipPage } from '@/v3/pages/graph/SearchRelationshipPage'
import { PageState } from '../../components/PageState'
import { PluginRoute } from '../../plugins/PluginRoute'
import { useNamespaceStore } from '../../namespace/store'

export function NamespaceTagsPage(): ReactNode {
  const { t } = useTranslation('pages')
  const [params, setParams] = useSearchParams()
  const activeKey = params.get('tab') === 'tags' ? 'tags' : 'groups'
  const changeTab = (key: string) => {
    const next = new URLSearchParams(params)
    next.set('tab', key)
    setParams(next)
  }
  return (
    <PluginRoute pluginKey="document.tags">
      <Tabs
        activeKey={activeKey}
        onChange={changeTab}
        items={[
          {
            key: 'groups',
            label: t('v3.namespace.pages.tags.tabGroups'),
            children: <TagGroup />,
          },
          {
            key: 'tags',
            label: t('v3.namespace.pages.tags.tabTags'),
            children: <Tag />,
          },
        ]}
      />
    </PluginRoute>
  )
}

export function NamespaceLexiconPage(): ReactNode {
  const { t } = useTranslation('pages')
  const [params, setParams] = useSearchParams()
  const activeKey = params.get('tab') === 'terms' ? 'terms' : 'synonyms'
  const changeTab = (key: string) => {
    const next = new URLSearchParams(params)
    next.set('tab', key)
    setParams(next)
  }
  return (
    <PluginRoute pluginKey="retrieval.lexicon">
      <Tabs
        activeKey={activeKey}
        onChange={changeTab}
        items={[
          {
            key: 'synonyms',
            label: t('v3.namespace.pages.lexicon.tabSynonyms'),
            children: <Synonym />,
          },
          {
            key: 'terms',
            label: t('v3.namespace.pages.lexicon.tabTerms'),
            children: <IndustryTerm />,
          },
        ]}
      />
    </PluginRoute>
  )
}

export function NamespaceGraphListPage(): ReactNode {
  return (
    <PluginRoute pluginKey="semantic.graph" allowDisabled>
      <GraphListPage />
    </PluginRoute>
  )
}

export function NamespaceGraphDetailPage(): ReactNode {
  return (
    <PluginRoute pluginKey="semantic.graph" allowDisabled>
      <GraphDetailPage />
    </PluginRoute>
  )
}

export function NamespaceGraphEditPage(): ReactNode {
  return (
    <PluginRoute pluginKey="semantic.graph">
      <GraphEditPage />
    </PluginRoute>
  )
}

export function NamespaceGraphSearchPage(): ReactNode {
  return (
    <PluginRoute pluginKey="semantic.graph" allowDisabled>
      <SearchRelationshipPage />
    </PluginRoute>
  )
}

export function NamespaceExcelPage(): ReactNode {
  return (
    <PluginRoute pluginKey="document.excel">
      <DocsPage />
    </PluginRoute>
  )
}

export function NamespaceQaPage(): ReactNode {
  return (
    <PluginRoute pluginKey="document.qa">
      <DocsPage />
    </PluginRoute>
  )
}

export function NamespaceSearchPage(): ReactNode {
  const [params] = useSearchParams()
  return params.get('search') !== null ? <SearchPage /> : <HomePage />
}

export function NamespaceWorkflowsPage(): ReactNode {
  const { id = '' } = useParams<{ id: string }>()
  const { t } = useTranslation('pages')
  const isAdmin =
    useNamespaceStore((state) =>
      state.namespaces.some((item) => item.id === id && item.is_admin),
    )
  return (
    <PluginRoute pluginKey="processing.workflow">
      <PageState
        kind="empty"
        title={t('v3.namespace.pages.workflows.empty')}
        action={
          isAdmin ? (
            <Link to={`/namespaces/${encodeURIComponent(id)}/capabilities`}>
              {t('v3.namespace.pages.workflows.manageCapabilities')}
            </Link>
          ) : undefined
        }
      />
    </PluginRoute>
  )
}
