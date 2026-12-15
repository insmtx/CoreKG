import { useEffect, useMemo, useRef, useState } from 'react'
import { Alert, App, Button, Modal, Progress, Select, Space, Table, Tag, Typography } from 'antd'
import {
  createNode,
  createRelation,
  listEdges,
  listNodes,
  listTags,
  type GraphEdge,
  type GraphNode,
  type GraphTag,
} from '@/api/v3/domains/graph'
import {
  buildImportPlan,
  parseImportInput,
  type ImportTypeMappings,
  type ImportPlanItem,
} from './importParser'

interface ImportResult {
  ok: boolean
  message?: string
}

export function QuickImportModal(props: {
  graphId: string
  open: boolean
  onClose: () => void
  onImported: (newNodeIds: string[]) => Promise<void> | void
}) {
  const { graphId, open } = props
  const { message } = App.useApp()
  const [text, setText] = useState('')
  const [nodes, setNodes] = useState<GraphNode[]>([])
  const [tags, setTags] = useState<GraphTag[]>([])
  const [edges, setEdges] = useState<GraphEdge[]>([])
  const [mappings, setMappings] = useState<ImportTypeMappings>({ classes: {}, relations: {} })
  const [results, setResults] = useState<Record<number, ImportResult>>({})
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState({ done: 0, total: 0 })
  const createdNodes = useRef(new Map<string, string>())

  useEffect(() => {
    if (!open) return
    setResults({})
    setText('')
    setMappings({ classes: {}, relations: {} })
    createdNodes.current.clear()
    Promise.all([listNodes(graphId, { limit: 200 }), listTags(graphId), listEdges(graphId)])
      .then(([nodePage, tagList, edgeList]) => {
        setNodes(nodePage.items)
        setTags(tagList.items)
        setEdges(edgeList.items)
      })
      .catch((error: unknown) => {
        message.error(error instanceof Error ? error.message : '加载图谱类型失败')
      })
  }, [graphId, message, open])

  const parsed = useMemo(() => parseImportInput(text), [text])
  const plan = useMemo(
    () => buildImportPlan(parsed.rows, nodes, tags, edges, mappings),
    [parsed.rows, nodes, tags, edges, mappings],
  )

  const readyItems = plan.items.filter(
    (item) => item.status === 'ready' && results[item.row.line]?.ok !== true,
  )
  const failures = Object.entries(results).flatMap(([line, result]) =>
    result.ok ? [] : [{ line: Number(line), message: result.message ?? '导入失败' }],
  )

  const submit = async () => {
    if (readyItems.length === 0) return
    setRunning(true)
    const nodeInfo = new Map(plan.newNodes.map((item) => [`${item.tagId}:${item.name}`, item]))
    const neededNodeKeys = new Set<string>()
    for (const item of readyItems) {
      if (item.subjectExistingId === null && item.subjectTagId !== null) {
        neededNodeKeys.add(`${item.subjectTagId}:${item.row.subject}`)
      }
      if (item.objectExistingId === null && item.objectTagId !== null) {
        neededNodeKeys.add(`${item.objectTagId}:${item.row.object}`)
      }
    }
    const nodeTasks = [...neededNodeKeys]
      .filter((key) => !createdNodes.current.has(key))
      .map((key) => {
        const info = nodeInfo.get(key)
        return async () => {
          if (info === undefined) throw new Error('缺少节点类型信息')
          try {
            const created = await createNode(graphId, { tag_id: info.tagId, name: info.name })
            createdNodes.current.set(key, created.public_id)
            return { key, ok: true as const }
          } catch (error) {
            return {
              key,
              ok: false as const,
              error: error instanceof Error ? error.message : '创建节点失败',
            }
          }
        }
      })

    const totalTasks = nodeTasks.length + readyItems.length
    let done = 0
    setProgress({ done: 0, total: totalTasks })
    await runPool(nodeTasks, 4, () => {
      done += 1
      setProgress({ done, total: totalTasks })
    })

    const updatedResults: Record<number, ImportResult> = {}
    const relationTasks = readyItems.map((item) => async () => {
      if (item.subjectTagId === null || item.objectTagId === null || item.relationTypeId === null) {
        return { item, ok: false as const, error: '缺少类型映射' }
      }
      const subjectKey = `${item.subjectTagId}:${item.row.subject}`
      const objectKey = `${item.objectTagId}:${item.row.object}`
      const subjectId = item.subjectExistingId ?? createdNodes.current.get(subjectKey)
      const objectId = item.objectExistingId ?? createdNodes.current.get(objectKey)
      if (subjectId === undefined || objectId === undefined) {
        return { item, ok: false as const, error: '起点或终点节点创建失败' }
      }
      try {
        await createRelation(graphId, {
          type_id: item.relationTypeId,
          subject: subjectId,
          object: objectId,
        })
        return { item, ok: true as const }
      } catch (error) {
        return {
          item,
          ok: false as const,
          error: error instanceof Error ? error.message : '创建关系失败',
        }
      }
    })
    await runPool(relationTasks, 4, (outcome) => {
      done += 1
      setProgress({ done, total: totalTasks })
      updatedResults[outcome.item.row.line] = outcome.ok
        ? { ok: true }
        : { ok: false, message: outcome.error }
    })
    setResults((current) => ({ ...current, ...updatedResults }))
    setRunning(false)
    const okItems = Object.values(updatedResults).filter((result) => result.ok)
    if (okItems.length > 0) {
      message.success(`已导入 ${okItems.length} 条关系`)
      await props.onImported([...createdNodes.current.values()])
    }
    if (!Object.values(updatedResults).some((result) => !result.ok)) {
      props.onClose()
    }
  }

  const unknownMappings = (
    <div className="flex flex-col gap-2">
      {plan.unknownClasses.length > 0 && (
        <Space wrap>
          <span className="text-xs text-gray-500">未匹配节点类型：</span>
          {plan.unknownClasses.map((className) => (
            <Select
              key={className}
              size="small"
              style={{ width: 190 }}
              placeholder={`为「${className}」选择类型`}
              value={mappings.classes[className]}
              onChange={(tagId: number) =>
                setMappings((current) => ({
                  ...current,
                  classes: { ...current.classes, [className]: tagId },
                }))
              }
              options={tags.map((tag) => ({ value: tag.tag_id, label: tag.tag_name }))}
            />
          ))}
        </Space>
      )}
      {plan.unknownRelations.length > 0 && (
        <Space wrap>
          <span className="text-xs text-gray-500">未匹配关系类型：</span>
          {plan.unknownRelations.map((relationName) => (
            <Select
              key={relationName}
              size="small"
              style={{ width: 190 }}
              placeholder={`为「${relationName}」选择关系`}
              value={mappings.relations[relationName]}
              onChange={(edgeId: number) =>
                setMappings((current) => ({
                  ...current,
                  relations: { ...current.relations, [relationName]: edgeId },
                }))
              }
              options={edges.map((edge) => ({ value: edge.edge_id, label: edge.name }))}
            />
          ))}
        </Space>
      )}
    </div>
  )

  return (
    <Modal
      title="快速添加节点与关系"
      open={open}
      onCancel={props.onClose}
      width={900}
      destroyOnHidden
      footer={
        <Space>
          {progress.total > 0 && running && (
            <Progress
              className="w-48"
              size="small"
              percent={Math.round((progress.done / Math.max(progress.total, 1)) * 100)}
            />
          )}
          <Button onClick={props.onClose} disabled={running}>
            取消
          </Button>
          <Button
            type="primary"
            loading={running}
            disabled={readyItems.length === 0}
            onClick={() => void submit()}
          >
            导入 {readyItems.length} 条
          </Button>
        </Space>
      }
    >
      <div className="flex flex-col gap-3">
        <div>
          <Typography.Text type="secondary" className="text-xs">
            {'每行一条：起点 -[关系类型]-> 终点，或带表头 CSV：'}
            {'subject,subject_class,relation,object,object_class（单次最多 200 行）'}
          </Typography.Text>
          <Space className="mt-2">
            <label className="cursor-pointer rounded border border-gray-300 px-3 py-1 text-sm">
              选择 CSV / 文本文件
              <input
                type="file"
                accept=".csv,.txt,text/csv,text/plain"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  if (file === undefined) return
                  void file.text().then(setText)
                  event.target.value = ''
                }}
              />
            </label>
            <Button size="small" disabled={running} onClick={() => setText('')}>
              清空
            </Button>
          </Space>
          <textarea
            className="mt-2 h-32 w-full rounded border border-gray-300 p-2 font-mono text-xs"
            placeholder={'张三 -[EMPLOYED_BY]-> 某公司\n或粘贴 CSV'}
            value={text}
            onChange={(event) => setText(event.target.value)}
            disabled={running}
          />
        </div>
        {parsed.errors.length > 0 && (
          <Alert
            type="warning"
            showIcon
            message="解析提示"
            description={
              <ul className="text-xs">
                {parsed.errors.slice(0, 10).map((error, index) => (
                  <li key={`${error.line}-${index}`}>
                    {error.line === 0 ? error.message : `第 ${error.line} 行：${error.message}`}
                  </li>
                ))}
              </ul>
            }
          />
        )}
        {unknownMappings}
        {failures.length > 0 && (
          <Alert
            type="error"
            showIcon
            message={`${failures.length} 行导入失败`}
            description={
              <ul className="text-xs">
                {failures.map((failure) => (
                  <li key={failure.line}>
                    第 {failure.line} 行：{failure.message}
                  </li>
                ))}
              </ul>
            }
          />
        )}
        <Table<ImportPlanItem>
          rowKey={(item) => item.row.line}
          size="small"
          dataSource={plan.items}
          pagination={{ pageSize: 8, hideOnSinglePage: true }}
          columns={[
            { title: '行', render: (_, item) => item.row.line, width: 48 },
            {
              title: '起点',
              render: (_, item) => (
                <span>
                  {item.row.subject}{' '}
                  {item.subjectExistingId !== null ? (
                    <Tag color="blue">复用已有节点</Tag>
                  ) : (
                    <Tag color="green">将新建节点</Tag>
                  )}
                </span>
              ),
            },
            {
              title: '关系',
              render: (_, item) => (
                <span>
                  {item.row.relation} {item.relationTypeId !== null && <Tag>将新建关系</Tag>}
                </span>
              ),
            },
            {
              title: '终点',
              render: (_, item) => (
                <span>
                  {item.row.object}{' '}
                  {item.objectExistingId !== null ? (
                    <Tag color="blue">复用已有节点</Tag>
                  ) : (
                    <Tag color="green">将新建节点</Tag>
                  )}
                </span>
              ),
            },
            {
              title: '状态',
              render: (_, item) => {
                const result = results[item.row.line]
                if (result?.ok) return <Tag color="green">已导入</Tag>
                if (result !== undefined && !result.ok) return <Tag color="red">失败</Tag>
                if (item.status === 'error') {
                  return <Tag color="red">错误：{item.errors.join('；')}</Tag>
                }
                return <Tag color="green">可导入</Tag>
              },
            },
          ]}
        />
      </div>
    </Modal>
  )
}

async function runPool<T>(
  tasks: Array<() => Promise<T>>,
  concurrency: number,
  onDone: (result: T) => void,
): Promise<void> {
  let next = 0
  const worker = async () => {
    while (next < tasks.length) {
      const index = next
      next += 1
      const result = await tasks[index]!()
      onDone(result)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker()))
}
