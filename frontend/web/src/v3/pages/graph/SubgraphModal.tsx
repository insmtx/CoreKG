import { useEffect, useState } from 'react'
import { Alert, Empty, Input, InputNumber, Modal, Select } from 'antd'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { GraphSubgraphResponse } from '@corekg/contracts'
import { fetchSubgraph, type GraphEdge, type GraphNode, type GraphTag } from '@/api/v3/domains/graph'
import { HttpError } from '@/api/v3/client'

const K = 'v3.namespace.pages.graph.explore'

/** query_timeout / 404 get dedicated copy; other errors surface the message. */
function queryErrorMessage(error: unknown, t: TFunction<'pages'>): string {
  if (error instanceof HttpError) {
    if (error.code === 'query_timeout') return t(`${K}.queryTimeout`)
    if (error.status === 404) return t(`${K}.nodeNotFound`)
  }
  return error instanceof Error && error.message !== ''
    ? error.message
    : t(`${K}.queryFailed`)
}

/** Multi-start bounded neighborhood (task 3.2 ruling 5); results merge into the canvas. */
export function SubgraphModal(props: {
  graphId: string
  nodes: GraphNode[]
  edges: GraphEdge[]
  tags: GraphTag[]
  open: boolean
  onClose: () => void
  onSubgraph: (response: GraphSubgraphResponse) => void
  initialStartIds?: string[] | undefined
}) {
  const { t } = useTranslation('pages')
  const [startIds, setStartIds] = useState<string[]>([])
  const [depth, setDepth] = useState(1)
  const [direction, setDirection] = useState<'out' | 'in' | 'both'>('both')
  const [edgeTypeId, setEdgeTypeId] = useState<number | undefined>()
  const [tagIds, setTagIds] = useState<number[]>([])
  const [limit, setLimit] = useState(200)
  const [asOf, setAsOf] = useState('')
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<GraphSubgraphResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [validation, setValidation] = useState<string | null>(null)

  useEffect(() => {
    if (!props.open) return
    setStartIds(props.initialStartIds ?? [])
    setDepth(1)
    setDirection('both')
    setEdgeTypeId(undefined)
    setTagIds([])
    setLimit(200)
    setAsOf('')
    setResult(null)
    setError(null)
    setValidation(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.open])

  const submit = async () => {
    if (startIds.length === 0) {
      setValidation(t(`${K}.subgraphStartsRequired`))
      return
    }
    setValidation(null)
    setLoading(true)
    setError(null)
    try {
      const response = await fetchSubgraph(props.graphId, {
        start_ids: startIds,
        depth,
        direction,
        limit,
        ...(edgeTypeId !== undefined ? { edge_type_id: edgeTypeId } : {}),
        ...(tagIds.length > 0 ? { tag_ids: tagIds } : {}),
        ...(asOf !== '' ? { as_of: new Date(`${asOf}T23:59:59.999Z`).toISOString() } : {}),
      })
      setResult(response)
      props.onSubgraph(response)
    } catch (caught) {
      setResult(null)
      setError(queryErrorMessage(caught, t))
    } finally {
      setLoading(false)
    }
  }

  return (
    <Modal
      title={t(`${K}.subgraphTitle`)}
      open={props.open}
      onCancel={props.onClose}
      okText={t(`${K}.subgraphSubmit`)}
      confirmLoading={loading}
      onOk={() => void submit()}
      width={640}
      destroyOnHidden
    >
      <div className="mt-4 flex flex-col gap-3">
        {validation !== null && <Alert type="error" showIcon message={validation} />}
        {error !== null && <Alert type="error" showIcon message={error} />}
        <label className="text-small text-[var(--color-text-tertiary)]">
          {t(`${K}.subgraphStarts`)}
          <Select
            className="mt-1 w-full"
            mode="multiple"
            maxCount={50}
            showSearch
            optionFilterProp="label"
            value={startIds}
            onChange={setStartIds}
            options={props.nodes.map((node) => ({
              value: node.public_id,
              label: t('v3.namespace.pages.graph.common.nodeOption', {
                name: node.name,
                class: node.class,
              }),
            }))}
          />
        </label>
        <div className="flex flex-wrap gap-3">
          <label className="text-small text-[var(--color-text-tertiary)]">
            {t(`${K}.subgraphDepth`)}
            <InputNumber
              className="mt-1 w-full"
              min={1}
              max={3}
              value={depth}
              onChange={(value) => setDepth(value ?? 1)}
            />
          </label>
          <label className="text-small text-[var(--color-text-tertiary)]">
            {t(`${K}.subgraphLimit`)}
            <InputNumber
              className="mt-1 w-full"
              min={1}
              max={500}
              value={limit}
              onChange={(value) => setLimit(value ?? 200)}
            />
          </label>
          <label className="text-small text-[var(--color-text-tertiary)]">
            {t(`${K}.direction`)}
            <Select
              className="mt-1 w-full"
              value={direction}
              onChange={setDirection}
              options={[
                { value: 'out', label: t(`${K}.directionOut`) },
                { value: 'in', label: t(`${K}.directionIn`) },
                { value: 'both', label: t(`${K}.directionBoth`) },
              ]}
            />
          </label>
        </div>
        <div className="flex gap-2">
          <label className="flex-1 text-small text-[var(--color-text-tertiary)]">
            {t(`${K}.edgeType`)}
            <Select
              className="mt-1 w-full"
              allowClear
              value={edgeTypeId}
              onChange={setEdgeTypeId}
              options={props.edges.map((edge) => ({ value: edge.edge_id, label: edge.name }))}
            />
          </label>
          <label className="flex-1 text-small text-[var(--color-text-tertiary)]">
            {t(`${K}.subgraphTags`)}
            <Select
              className="mt-1 w-full"
              mode="multiple"
              allowClear
              value={tagIds}
              onChange={setTagIds}
              options={props.tags.map((tag) => ({ value: tag.tag_id, label: tag.tag_name }))}
            />
          </label>
          <label className="flex-1 text-small text-[var(--color-text-tertiary)]">
            {t(`${K}.asOf`)}
            <Input
              className="mt-1"
              type="date"
              value={asOf}
              onChange={(event) => setAsOf(event.target.value)}
            />
          </label>
        </div>

        {result !== null && (
          <div className="flex flex-col gap-2">
            {result.truncated && (
              <Alert type="warning" showIcon message={t(`${K}.subgraphTruncated`)} />
            )}
            {result.nodes.length === 0 ? (
              <Empty description={t(`${K}.subgraphEmpty`)} />
            ) : (
              <p className="text-body text-[var(--color-text-secondary)]">
                {t(`${K}.subgraphSummary`, {
                  nodes: result.nodes.length,
                  edges: result.edges.length,
                })}
              </p>
            )}
          </div>
        )}
      </div>
    </Modal>
  )
}
