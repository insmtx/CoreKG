import { useCallback, useEffect, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { App, Button, Card, Empty, Select, Skeleton, Space, Table, Tag } from 'antd'
import { useTranslation } from 'react-i18next'
import {
  getGraph,
  listNodes,
  queryGraph,
  type GraphNode,
  type GraphRelation,
  type GraphSubgraph,
  type GraphSummary,
} from '@/api/v3/domains/graph'
import { currentNamespaceId } from '@/v3/namespace/store'
import { useNamespacePlugin } from '@/v3/namespace/plugins'
import { DisabledPluginNotice } from '../../plugins/DisabledPluginNotice'
import { statusLabel } from '../../status'
import { graphPath } from './paths'
import { GraphCanvas } from './GraphCanvas'

export function SearchRelationshipPage() {
  const [params] = useSearchParams()
  const routeParams = useParams<{ id: string }>()
  const graphId = params.get('id') ?? ''
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [graph, setGraph] = useState<GraphSummary | null>(null)
  const namespaceId =
    routeParams.id ?? currentNamespaceId() ?? graph?.namespace_id ?? ''
  const plugin = useNamespacePlugin(namespaceId, 'semantic.graph')
  const disabled = plugin !== undefined && !plugin.enabled
  const [nodes, setNodes] = useState<GraphNode[]>([])
  const [start, setStart] = useState<string | undefined>()
  const [depth, setDepth] = useState(1)
  const [direction, setDirection] = useState<'out' | 'in' | 'both'>('both')
  const [subgraph, setSubgraph] = useState<GraphSubgraph | null>(null)
  const [loading, setLoading] = useState(true)
  const [searching, setSearching] = useState(false)

  const load = useCallback(async () => {
    if (!graphId) return
    setLoading(true)
    try {
      const [info, nodePage] = await Promise.all([
        getGraph(graphId),
        listNodes(graphId, { limit: 200 }),
      ])
      setGraph(info)
      setNodes(nodePage.items)
    } catch (error) {
      message.error(
        error instanceof Error ? error.message : t('v3.namespace.pages.graph.search.loadFailed'),
      )
    } finally {
      setLoading(false)
    }
  }, [graphId, message, t])

  useEffect(() => {
    void load()
  }, [load])

  const search = async () => {
    if (!start) {
      message.warning(t('v3.namespace.pages.graph.search.chooseStart'))
      return
    }
    setSearching(true)
    try {
      setSubgraph(await queryGraph(graphId, { start, depth, direction, limit: 300 }))
    } catch (error) {
      message.error(
        error instanceof Error ? error.message : t('v3.namespace.pages.graph.search.searchFailed'),
      )
    } finally {
      setSearching(false)
    }
  }

  if (!graphId) {
    return <div className="p-6">{t('v3.namespace.pages.graph.common.missingId')}</div>
  }
  if (loading) return <Skeleton active className="p-6" />
  if (!graph) {
    return <div className="p-6">{t('v3.namespace.pages.graph.common.notFound')}</div>
  }

  const names = new Map((subgraph?.nodes ?? []).map((node) => [node.public_id, node.name]))

  return (
    <div className="v3-page v3-page--wide">
      <div className="v3-page-header">
        <Link to={graphPath(namespaceId, 'list')}>
          {t('v3.namespace.pages.graph.common.backToList')}
        </Link>
        <h1 className="text-xl font-semibold">
          {t('v3.namespace.pages.graph.search.title', { name: graph.name })}
        </h1>
        <Link className="ml-auto" to={graphPath(namespaceId, 'detail', graphId)}>
          {t('v3.namespace.pages.graph.common.viewGraph')}
        </Link>
      </div>

      {disabled && <DisabledPluginNotice namespaceId={namespaceId} pluginKey="semantic.graph" />}

      <Card>
        <Space wrap>
          <Select
            showSearch
            optionFilterProp="label"
            placeholder={t('v3.namespace.pages.graph.search.selectStart')}
            style={{ width: 300 }}
            value={start}
            onChange={setStart}
            options={nodes.map((node) => ({
              value: node.public_id,
              label: t('v3.namespace.pages.graph.common.nodeOption', {
                name: node.name,
                class: node.class,
              }),
            }))}
          />
          <Select
            value={depth}
            style={{ width: 120 }}
            onChange={setDepth}
            options={[1, 2, 3].map((value) => ({
              value,
              label: t('v3.namespace.pages.graph.search.depth', { value }),
            }))}
          />
          <Select
            value={direction}
            style={{ width: 120 }}
            onChange={setDirection}
            options={[
              { value: 'both', label: t('v3.namespace.pages.graph.search.directionBoth') },
              { value: 'out', label: t('v3.namespace.pages.graph.search.directionOut') },
              { value: 'in', label: t('v3.namespace.pages.graph.search.directionIn') },
            ]}
          />
          <Button type="primary" loading={searching} onClick={() => void search()}>
            {t('v3.namespace.pages.graph.search.retrieve')}
          </Button>
        </Space>
      </Card>

      {subgraph === null ? (
        <Empty description={t('v3.namespace.pages.graph.search.empty')} />
      ) : (
        <div className="flex flex-col gap-4">
          <Card
            title={t('v3.namespace.pages.graph.search.graphTitle', {
              nodes: subgraph.nodes.length,
              edges: subgraph.edges.length,
            })}
          >
            <GraphCanvas nodes={subgraph.nodes} edges={subgraph.edges} selectedId={start} />
          </Card>
          <Card title={t('v3.namespace.pages.graph.search.relationList')}>
            <Table
              rowKey="public_id"
              size="small"
              dataSource={subgraph.edges}
              pagination={{ pageSize: 20, hideOnSinglePage: true }}
              columns={[
                { title: t('v3.namespace.pages.graph.common.relationType'), dataIndex: 'type' },
                {
                  title: t('v3.namespace.pages.graph.common.source'),
                  render: (_, row: GraphRelation) => names.get(row.subject) ?? row.subject,
                },
                {
                  title: t('v3.namespace.pages.graph.common.target'),
                  render: (_, row: GraphRelation) => names.get(row.object) ?? row.object,
                },
                {
                  title: t('v3.namespace.pages.graph.common.status'),
                  dataIndex: 'status',
                  render: (value: string) => (
                    <Tag color={value === 'published' ? 'green' : 'gold'}>{statusLabel(value)}</Tag>
                  ),
                },
              ]}
            />
          </Card>
        </div>
      )}
    </div>
  )
}
