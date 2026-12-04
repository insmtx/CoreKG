import { useCallback, useEffect, useState } from 'react'
import {
  App,
  Button,
  Card,
  Checkbox,
  Empty,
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
} from '@/api/v3/domains/graph'

export function ReviewPanel(props: { graphId: string; spaceId: string; edges: GraphEdge[] }) {
  const { graphId, spaceId, edges } = props
  const { message } = App.useApp()
  const [documents, setDocuments] = useState<GraphDocumentNode[]>([])
  const [selectedDocs, setSelectedDocs] = useState<string[]>([])
  const [runs, setRuns] = useState<ExtractionRun[]>([])
  const [reviews, setReviews] = useState<ReviewCandidate[]>([])
  const [selectedCandidates, setSelectedCandidates] = useState<string[]>([])
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [docPage, runPage, reviewPage] = await Promise.all([
        listGraphDocuments(spaceId),
        listExtractions(graphId),
        listReviews(graphId),
      ])
      setDocuments(docPage.items.filter((node) => !node.is_dir && node.document_id !== null))
      setRuns(runPage.items)
      setReviews(reviewPage.items.filter((item) => item.status === 'proposed'))
    } catch (error) {
      message.error(error instanceof Error ? error.message : '加载抽取与审核数据失败')
    } finally {
      setLoading(false)
    }
  }, [graphId, message, spaceId])

  useEffect(() => {
    void load()
  }, [load])

  const upload: UploadProps['customRequest'] = (options) => {
    const file = options.file as File
    uploadGraphDocument(spaceId, file, (progress) => options.onProgress?.(progress))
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

  const decide = async (candidateId: string, approve: boolean) => {
    try {
      const result = approve
        ? await approveReview(candidateId, 'approved in review panel')
        : await rejectReview(candidateId, 'rejected in review panel')
      message.success(approve ? `已通过（${result.decision}）` : '已拒绝')
      await load()
    } catch (error) {
      message.error(error instanceof Error ? error.message : '操作失败')
    }
  }

  const publishSelected = async () => {
    if (selectedCandidates.length === 0) return
    try {
      await batchPublish(graphId, selectedCandidates)
      message.success(`已提交 ${selectedCandidates.length} 条候选`)
      setSelectedCandidates([])
      await load()
    } catch (error) {
      message.error(error instanceof Error ? error.message : '批量发布失败')
    }
  }

  const edgeName = (typeId: unknown) =>
    edges.find((edge) => edge.edge_id === Number(typeId))?.name ?? `#${String(typeId)}`

  return (
    <div className="flex flex-col gap-4">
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
          </Space>
        }
      >
        <Table
          rowKey="public_id"
          size="small"
          loading={loading}
          dataSource={reviews}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          rowSelection={{
            selectedRowKeys: selectedCandidates,
            onChange: (keys) => setSelectedCandidates(keys as string[]),
          }}
          columns={[
            {
              title: '类型',
              dataIndex: 'target_type',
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
              render: (value: number | null) => (value === null ? '-' : value.toFixed(2)),
            },
            {
              title: '操作',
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
    </div>
  )
}
