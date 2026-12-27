import { useEffect, useState } from 'react'
import { Alert, Empty, Input, InputNumber, Modal, Select, Tag } from 'antd'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { GraphPath, GraphPathsResponse } from '@corekg/contracts'
import { findPaths, type GraphEdge, type GraphNode } from '@/api/v3/domains/graph'
import { HttpError } from '@/api/v3/client'

const K = 'v3.namespace.pages.graph.explore'

/** Bounded simple-path search (task 3.2 ruling 4); results merge into the canvas. */
export function PathAnalysisModal(props: {
  graphId: string
  nodes: GraphNode[]
  edges: GraphEdge[]
  open: boolean
  onClose: () => void
  onPaths: (response: GraphPathsResponse) => void
  onPathFocus: (path: GraphPath) => void
  initialFrom?: string | undefined
  initialTo?: string | undefined
}) {
  const { t } = useTranslation('pages')
  const [from, setFrom] = useState<string | undefined>()
  const [to, setTo] = useState<string | undefined>()
  const [maxDepth, setMaxDepth] = useState(3)
  const [limit, setLimit] = useState(5)
  const [direction, setDirection] = useState<'out' | 'in' | 'both'>('both')
  const [edgeTypeId, setEdgeTypeId] = useState<number | undefined>()
  const [asOf, setAsOf] = useState('')
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<GraphPathsResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [validation, setValidation] = useState<string | null>(null)

  useEffect(() => {
    if (!props.open) return
    setFrom(props.initialFrom)
    setTo(props.initialTo)
    setMaxDepth(3)
    setLimit(5)
    setDirection('both')
    setEdgeTypeId(undefined)
    setAsOf('')
    setResult(null)
    setError(null)
    setValidation(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.open])

  const nodeOptions = props.nodes.map((node) => ({
    value: node.public_id,
    label: t('v3.namespace.pages.graph.common.nodeOption', {
      name: node.name,
      class: node.class,
    }),
  }))

  const submit = async () => {
    if (from === undefined || to === undefined) {
      setValidation(t(`${K}.pathRequired`))
      return
    }
    setValidation(null)
    setLoading(true)
    setError(null)
    try {
      const response = await findPaths(props.graphId, {
        from,
        to,
        max_depth: maxDepth,
        limit,
        direction,
        ...(edgeTypeId !== undefined ? { edge_type_id: edgeTypeId } : {}),
        ...(asOf !== '' ? { as_of: new Date(`${asOf}T23:59:59.999Z`).toISOString() } : {}),
      })
      setResult(response)
      props.onPaths(response)
    } catch (caught) {
      setResult(null)
      setError(queryErrorMessage(caught, t))
    } finally {
      setLoading(false)
    }
  }

  return (
    <Modal
      title={t(`${K}.pathTitle`)}
      open={props.open}
      onCancel={props.onClose}
      okText={t(`${K}.pathSubmit`)}
      confirmLoading={loading}
      onOk={() => void submit()}
      width={640}
      destroyOnHidden
    >
      <div className="mt-4 flex flex-col gap-3">
        {validation !== null && <Alert type="error" showIcon message={validation} />}
        {error !== null && <Alert type="error" showIcon message={error} />}
        <div className="flex gap-2">
          <label className="flex-1 text-small text-[var(--color-text-tertiary)]">
            {t(`${K}.pathFrom`)}
            <Select
              className="mt-1 w-full"
              showSearch
              optionFilterProp="label"
              value={from}
              onChange={setFrom}
              options={nodeOptions}
            />
          </label>
          <label className="flex-1 text-small text-[var(--color-text-tertiary)]">
            {t(`${K}.pathTo`)}
            <Select
              className="mt-1 w-full"
              showSearch
              optionFilterProp="label"
              value={to}
              onChange={setTo}
              options={nodeOptions}
            />
          </label>
        </div>
        <div className="flex flex-wrap gap-3">
          <label className="text-small text-[var(--color-text-tertiary)]">
            {t(`${K}.pathMaxDepth`)}
            <InputNumber
              className="mt-1 w-full"
              min={1}
              max={5}
              value={maxDepth}
              onChange={(value) => setMaxDepth(value ?? 3)}
            />
          </label>
          <label className="text-small text-[var(--color-text-tertiary)]">
            {t(`${K}.pathLimit`)}
            <InputNumber
              className="mt-1 w-full"
              min={1}
              max={20}
              value={limit}
              onChange={(value) => setLimit(value ?? 5)}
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
            {result.truncated && <Alert type="warning" showIcon message={t(`${K}.pathTruncated`)} />}
            {result.paths.length === 0 ? (
              <Empty description={t(`${K}.pathEmpty`)} />
            ) : (
              <ul className="flex flex-col gap-1">
                {result.paths.map((path, index) => (
                  <li key={index}>
                    <a
                      data-path-index={index}
                      className="block rounded bg-[var(--color-bg-page)] p-2 text-body"
                      onClick={() => props.onPathFocus(path)}
                    >
                      <Tag>{t(`${K}.pathLength`, { length: path.length })}</Tag>
                      {path.nodes
                        .map((node, nodeIndex) =>
                          nodeIndex === 0
                            ? node.name
                            : ` —${path.edges[nodeIndex - 1]?.type ?? '?'}→ ${node.name}`,
                        )
                        .join('')}
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </Modal>
  )
}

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
