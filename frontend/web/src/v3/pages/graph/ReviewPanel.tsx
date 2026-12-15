import { useCallback, useEffect, useState } from 'react'
import {
  App,
  Button,
  Card,
  Checkbox,
  Empty,
  InputNumber,
  Select,
  Space,
  Table,
  Tag,
  Upload,
} from 'antd'
import type { UploadProps } from 'antd'
import {
  approveReview,
  batchPublish,
  listExtractions,
  listGraphDocuments,
  listReviews,
  rejectReview,
  triggerExtraction,
  uploadGraphDocument,
  type ExtractionRun,
  type GraphDocumentNode,
  type GraphEdge,
  type ReviewCandidate,
  type ReviewFilters,
} from '@/api/v3/domains/graph'

export function ReviewPanel(props: {
  graphId: string
  namespaceId: string
  edges: GraphEdge[]
  active?: boolean
  onGraphChanged?: (nodePublicId?: string) => Promise<void> | void
}) {
  const { graphId, namespaceId, edges } = props
  const active = props.active ?? true
  const { message } = App.useApp()
  const [documents, setDocuments] = useState<GraphDocumentNode[]>([])
  const [selectedDocs, setSelectedDocs] = useState<string[]>([])
  const [runs, setRuns] = useState<ExtractionRun[]>([])
  const [reviews, setReviews] = useState<ReviewCandidate[]>([])
  const [selectedCandidates, setSelectedCandidates] = useState<string[]>([])
  const [activeIndex, setActiveIndex] = useState(0)
  const [focusedEvidence, setFocusedEvidence] = useState(false)
  const [loading, setLoading] = useState(true)
  const [targetType, setTargetType] = useState<'entity' | 'relation' | undefined>()
  const [minConfidence, setMinConfidence] = useState<number | null>(null)
  const [maxConfidence, setMaxConfidence] = useState<number | null>(null)
  const [limit, setLimit] = useState(100)

  const filters: ReviewFilters = {
    ...(targetType === undefined ? {} : { target_type: targetType }),
    ...(minConfidence === null ? {} : { min_confidence: minConfidence }),
    ...(maxConfidence === null ? {} : { max_confidence: maxConfidence }),
    limit,
  }

  const loadReviews = useCallback(async () => {
    try {
      const reviewPage = await listReviews(graphId, {
        ...(targetType === undefined ? {} : { target_type: targetType }),
        ...(minConfidence === null ? {} : { min_confidence: minConfidence }),
        ...(maxConfidence === null ? {} : { max_confidence: maxConfidence }),
        limit,
      })
      setReviews(reviewPage.items)
      setActiveIndex((index) => Math.min(index, Math.max(reviewPage.items.length - 1, 0)))
      setSelectedCandidates((current) =>
        current.filter((id) => reviewPage.items.some((item) => item.public_id === id)),
      )
    } catch (error) {
      message.error(error instanceof Error ? error.message : '加载审核候选失败')
    }
  }, [graphId, limit, maxConfidence, message, minConfidence, targetType])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [docPage, runPage] = await Promise.all([
        listGraphDocuments(namespaceId),
        listExtractions(graphId),
      ])
      setDocuments(docPage.items.filter((node) => !node.is_dir && node.document_id !== null))
      setRuns(runPage.items)
      await loadReviews()
    } catch (error) {
      message.error(error instanceof Error ? error.message : '加载抽取与审核数据失败')
    } finally {
      setLoading(false)
    }
  }, [graphId, loadReviews, message, namespaceId])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    setActiveIndex(0)
    setFocusedEvidence(false)
  }, [targetType, minConfidence, maxConfidence, limit])

  const upload: UploadProps['customRequest'] = (options) => {
    const file = options.file as File
    uploadGraphDocument(namespaceId, file, (progress) => options.onProgress?.(progress))
      .then(async (result) => {
        options.onSuccess?.(result)
        message.success(`${result.document.title} 已上传，解析状态 ${result.parse_status}`)
        await load()
      })
      .catch((error: unknown) => {
        options.onError?.(error instanceof Error ? error : new Error(String(error)))
        message.error(error instanceof Error ? error.message : '上传失败')
      })
  }

  const startExtraction = async () => {
    try {
      const result = await triggerExtraction(graphId, {
        ...(selectedDocs.length === 0 ? {} : { document_ids: selectedDocs }),
      })
      if (result.items.length === 0) {
        message.warning('所选范围内没有已解析完成的文档，请等待解析或换文档')
      } else {
        message.success(`已排队 ${result.items.length} 个抽取任务`)
      }
      await load()
    } catch (error) {
      message.error(error instanceof Error ? error.message : '触发抽取失败')
    }
  }

  const decide = useCallback(
    async (candidateId: string, approve: boolean) => {
      try {
        if (approve) {
          const result = await approveReview(candidateId, 'approved in review panel')
          message.success(`已通过（${result.decision}）`)
          await props.onGraphChanged?.(result.target_public_id ?? undefined)
        } else {
          await rejectReview(candidateId, 'rejected in review panel')
          message.success('已拒绝')
        }
        await loadReviews()
      } catch (error) {
        message.error(error instanceof Error ? error.message : '操作失败')
      }
    },
    [loadReviews, message, props],
  )

  useEffect(() => {
    if (!active) return
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (
        target !== null &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }
      if (reviews.length === 0) return
      const current = reviews[Math.min(activeIndex, reviews.length - 1)]
      if (event.key === 'j' || event.key === 'J') {
        event.preventDefault()
        setFocusedEvidence(false)
        setActiveIndex((index) => Math.min(index + 1, reviews.length - 1))
      } else if (event.key === 'k' || event.key === 'K') {
        event.preventDefault()
        setFocusedEvidence(false)
        setActiveIndex((index) => Math.max(index - 1, 0))
      } else if ((event.key === 'a' || event.key === 'A') && current !== undefined) {
        event.preventDefault()
        void decide(current.public_id, true)
      } else if ((event.key === 'r' || event.key === 'R') && current !== undefined) {
        event.preventDefault()
        void decide(current.public_id, false)
      } else if (event.key === 'Tab' && current !== undefined) {
        if (!focusedEvidence) {
          event.preventDefault()
          setFocusedEvidence(true)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active, activeIndex, decide, focusedEvidence, reviews])

  const publishSelected = async () => {
    if (selectedCandidates.length === 0) return
    try {
      await batchPublish(graphId, selectedCandidates)
      message.success(`已提交 ${selectedCandidates.length} 条候选`)
      setSelectedCandidates([])
      await props.onGraphChanged?.()
      await loadReviews()
    } catch (error) {
      message.error(error instanceof Error ? error.message : '批量发布失败')
    }
  }

  const rejectSelected = async () => {
    if (selectedCandidates.length === 0) return
    const ids = [...selectedCandidates]
    try {
      await runPool(
        ids.map((id) => () => rejectReview(id, 'batch rejected in review panel')),
        4,
      )
      message.success(`已拒绝 ${ids.length} 条候选`)
      setSelectedCandidates([])
      await loadReviews()
    } catch (error) {
      message.error(error instanceof Error ? error.message : '批量拒绝失败')
    }
  }

  const edgeName = (typeId: unknown) =>
    edges.find((edge) => edge.edge_id === Number(typeId))?.name ?? `#${String(typeId)}`

  const activePublicId = reviews[Math.min(activeIndex, Math.max(reviews.length - 1, 0))]?.public_id

  return (
    <div className="flex flex-col gap-4" data-review-filters={JSON.stringify(filters)}>
      <Card
        title="待审核候选"
        extra={
          <Space>
            <Button onClick={() => setSelectedCandidates(reviews.map((item) => item.public_id))}>
              全选
            </Button>
            <Button
              type="primary"
              disabled={selectedCandidates.length === 0}
              onClick={() => void publishSelected()}
            >
              批量通过（{selectedCandidates.length}）
            </Button>
            <Button
              danger
              disabled={selectedCandidates.length === 0}
              onClick={() => void rejectSelected()}
            >
              批量拒绝
            </Button>
          </Space>
        }
      >
        <Space wrap className="mb-3">
          <Select
            allowClear
            placeholder="类型：全部"
            style={{ width: 130 }}
            value={targetType}
            onChange={(value: 'entity' | 'relation' | undefined) => setTargetType(value)}
            options={[
              { value: 'entity', label: '实体' },
              { value: 'relation', label: '关系' },
            ]}
          />
          <InputNumber
            min={0}
            max={1}
            step={0.05}
            placeholder="最低置信度"
            value={minConfidence}
            onChange={(value) => setMinConfidence(value ?? null)}
          />
          <InputNumber
            min={0}
            max={1}
            step={0.05}
            placeholder="最高置信度"
            value={maxConfidence}
            onChange={(value) => setMaxConfidence(value ?? null)}
          />
          <Select
            style={{ width: 120 }}
            value={limit}
            onChange={setLimit}
            options={[
              { value: 50, label: '最多 50 条' },
              { value: 100, label: '最多 100 条' },
              { value: 200, label: '最多 200 条' },
            ]}
          />
          <span className="text-xs text-gray-400">
            共 {reviews.length} 条；快捷键 J/K 移动、A 通过、R 拒绝、Tab 查看证据
          </span>
        </Space>
        <Table
          rowKey="public_id"
          size="small"
          loading={loading}
          dataSource={reviews}
          pagination={false}
          scroll={{ y: 460 }}
          rowClassName={(row) => (row.public_id === activePublicId ? 'bg-blue-50' : '')}
          rowSelection={{
            selectedRowKeys: selectedCandidates,
            onChange: (keys) => setSelectedCandidates(keys as string[]),
          }}
          onRow={(row) => ({
            onClick: () => {
              const index = reviews.findIndex((item) => item.public_id === row.public_id)
              if (index >= 0) setActiveIndex(index)
            },
          })}
          columns={[
            {
              title: '类型',
              dataIndex: 'target_type',
              width: 64,
              render: (value: string) => (value === 'entity' ? '实体' : '关系'),
            },
            {
              title: '内容',
              render: (_, row) => {
                const payload = row.payload
                if (row.target_type === 'entity') {
                  return String(payload.name ?? '')
                }
                return `${String(payload.subject_name ?? '')} → ${edgeName(payload.type_id)} → ${String(
                  payload.object_name ?? '',
                )}`
              },
            },
            {
              title: '置信度',
              dataIndex: 'confidence',
              width: 72,
              render: (value: number | null) => (value === null ? '-' : value.toFixed(2)),
            },
            {
              title: '证据原文',
              render: (_, row) => (
                <div className="flex flex-col gap-1">
                  {row.evidence.length === 0 ? (
                    <span className="text-xs text-gray-400">无证据</span>
                  ) : (
                    row.evidence.map((evidence) => (
                      <div
                        key={evidence.public_id}
                        className={`rounded p-1 text-xs ${
                          focusedEvidence && row.public_id === activePublicId
                            ? 'bg-yellow-100'
                            : 'bg-gray-50'
                        }`}
                      >
                        {evidence.content}
                        {evidence.page === null ? null : (
                          <span className="ml-2 text-gray-400">第 {evidence.page} 页</span>
                        )}
                      </div>
                    ))
                  )}
                </div>
              ),
            },
            {
              title: '操作',
              width: 100,
              render: (_, row) => (
                <Space>
                  <a onClick={() => void decide(row.public_id, true)}>通过</a>
                  <a className="text-red-500" onClick={() => void decide(row.public_id, false)}>
                    拒绝
                  </a>
                </Space>
              ),
            },
          ]}
          locale={{ emptyText: <Empty description="没有待审核候选" /> }}
        />
      </Card>

      <Card
        title="源文档"
        extra={
          <Space>
            <Upload showUploadList={false} customRequest={upload}>
              <Button>上传文档</Button>
            </Upload>
            <Button onClick={() => void load()}>刷新</Button>
          </Space>
        }
      >
        {documents.length === 0 ? (
          <Empty description="这个图谱还没有源文档，先上传并等待解析" />
        ) : (
          <Checkbox.Group
            value={selectedDocs}
            onChange={(values) => setSelectedDocs(values as string[])}
          >
            <Space direction="vertical">
              {documents.map((node) => (
                <Checkbox key={node.id} value={node.document_id as string}>
                  {node.name}
                </Checkbox>
              ))}
            </Space>
          </Checkbox.Group>
        )}
        <p className="mt-3 text-xs text-gray-400">
          不勾选文档时，将对图谱内全部已解析文档抽取。扫描件由服务端 OCR 后参与抽取。
        </p>
        <Button type="primary" className="mt-3" onClick={() => void startExtraction()}>
          开始抽取
        </Button>
      </Card>

      <Card title="抽取任务">
        <Table
          rowKey="public_id"
          size="small"
          loading={loading}
          dataSource={runs}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          columns={[
            {
              title: '状态',
              dataIndex: 'status',
              render: (value: string) => (
                <Tag
                  color={
                    value === 'succeeded'
                      ? 'green'
                      : value === 'failed'
                        ? 'red'
                        : value === 'running'
                          ? 'blue'
                          : 'default'
                  }
                >
                  {value}
                </Tag>
              ),
            },
            {
              title: '进度',
              render: (_, row) => `${row.block_done}/${row.block_total}`,
            },
            { title: '错误', dataIndex: 'error', render: (value: string) => value || '-' },
            { title: '创建时间', dataIndex: 'created_at' },
          ]}
        />
      </Card>
    </div>
  )
}

async function runPool<T>(tasks: Array<() => Promise<T>>, concurrency: number): Promise<T[]> {
  const results: T[] = []
  let next = 0
  const worker = async () => {
    while (next < tasks.length) {
      const index = next
      next += 1
      results[index] = await tasks[index]!()
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker()))
  return results
}
