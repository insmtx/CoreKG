import { useEffect, useMemo, useRef, useState } from 'react'
import { Alert, App, Button, Input, Modal, Progress, Select, Space, Table, Tag, Typography } from 'antd'
import { useTranslation } from 'react-i18next'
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
  const { t } = useTranslation('pages')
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
  const fileInputRef = useRef<HTMLInputElement>(null)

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
        message.error(
          error instanceof Error
            ? error.message
            : t('v3.namespace.pages.graph.import.loadTypesFailed'),
        )
      })
  }, [graphId, message, open, t])

  const parsed = useMemo(() => parseImportInput(text), [text])
  const plan = useMemo(
    () => buildImportPlan(parsed.rows, nodes, tags, edges, mappings),
    [parsed.rows, nodes, tags, edges, mappings],
  )

  const readyItems = plan.items.filter(
    (item) => item.status === 'ready' && results[item.row.line]?.ok !== true,
  )
  const failures = Object.entries(results).flatMap(([line, result]) =>
    result.ok ? [] : [{ line: Number(line), message: result.message ?? t('v3.namespace.pages.graph.import.defaultFailure') }],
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
          if (info === undefined) {
            throw new Error(t('v3.namespace.pages.graph.import.missingNodeType'))
          }
          try {
            const created = await createNode(graphId, { tag_id: info.tagId, name: info.name })
            createdNodes.current.set(key, created.public_id)
            return { key, ok: true as const }
          } catch (error) {
            return {
              key,
              ok: false as const,
              error:
                error instanceof Error
                  ? error.message
                  : t('v3.namespace.pages.graph.common.createNodeFailed'),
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
        return {
          item,
          ok: false as const,
          error: t('v3.namespace.pages.graph.import.missingTypeMapping'),
        }
      }
      const subjectKey = `${item.subjectTagId}:${item.row.subject}`
      const objectKey = `${item.objectTagId}:${item.row.object}`
      const subjectId = item.subjectExistingId ?? createdNodes.current.get(subjectKey)
      const objectId = item.objectExistingId ?? createdNodes.current.get(objectKey)
      if (subjectId === undefined || objectId === undefined) {
        return {
          item,
          ok: false as const,
          error: t('v3.namespace.pages.graph.import.endpointCreateFailed'),
        }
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
          error:
            error instanceof Error
              ? error.message
              : t('v3.namespace.pages.graph.common.createRelationFailed'),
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
      message.success(
        t('v3.namespace.pages.graph.import.importedCount', { count: okItems.length }),
      )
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
          <span className="text-small text-[var(--color-text-tertiary)]">
            {t('v3.namespace.pages.graph.import.unmatchedClasses')}
          </span>
          {plan.unknownClasses.map((className) => (
            <Select
              key={className}
              size="small"
              style={{ width: 190 }}
              placeholder={t('v3.namespace.pages.graph.import.classPlaceholder', {
                name: className,
              })}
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
          <span className="text-small text-[var(--color-text-tertiary)]">
            {t('v3.namespace.pages.graph.import.unmatchedRelations')}
          </span>
          {plan.unknownRelations.map((relationName) => (
            <Select
              key={relationName}
              size="small"
              style={{ width: 190 }}
              placeholder={t('v3.namespace.pages.graph.import.relationPlaceholder', {
                name: relationName,
              })}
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
      title={t('v3.namespace.pages.graph.import.title')}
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
            {t('v3.namespace.pages.graph.common.cancel')}
          </Button>
          <Button
            type="primary"
            loading={running}
            disabled={readyItems.length === 0}
            onClick={() => void submit()}
          >
            {t('v3.namespace.pages.graph.import.importButton', { count: readyItems.length })}
          </Button>
        </Space>
      }
    >
      <div className="flex flex-col gap-3">
        <div>
          <Typography.Text type="secondary" className="text-small">
            {t('v3.namespace.pages.graph.import.formatHint')}
            {' '}
            {t('v3.namespace.pages.graph.import.formatHintCsv')}
          </Typography.Text>
          <Space className="mt-2">
            <Button
              size="small"
              disabled={running}
              onClick={() => fileInputRef.current?.click()}
            >
              {t('v3.namespace.pages.graph.import.chooseFile')}
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,.txt,text/csv,text/plain"
              className="hidden"
              aria-label={t('v3.namespace.pages.graph.import.chooseFile')}
              onChange={(event) => {
                const file = event.target.files?.[0]
                if (file === undefined) return
                void file.text().then(setText)
                event.target.value = ''
              }}
            />
            <Button size="small" disabled={running} onClick={() => setText('')}>
              {t('v3.namespace.pages.graph.import.clear')}
            </Button>
          </Space>
          <Input.TextArea
            className="mt-2 font-mono text-small"
            rows={5}
            placeholder={t('v3.namespace.pages.graph.import.textareaPlaceholder')}
            value={text}
            onChange={(event) => setText(event.target.value)}
            disabled={running}
          />
        </div>
        {parsed.errors.length > 0 && (
          <Alert
            type="warning"
            showIcon
            message={t('v3.namespace.pages.graph.import.parseHints')}
            description={
              <ul className="text-small">
                {parsed.errors.slice(0, 10).map((error, index) => (
                  <li key={`${error.line}-${index}`}>
                    {error.line === 0
                      ? error.message
                      : t('v3.namespace.pages.graph.import.errorLine', {
                          line: error.line,
                          message: error.message,
                        })}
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
            message={t('v3.namespace.pages.graph.import.failuresTitle', {
              count: failures.length,
            })}
            description={
              <ul className="text-small">
                {failures.map((failure) => (
                  <li key={failure.line}>
                    {t('v3.namespace.pages.graph.import.errorLine', {
                      line: failure.line,
                      message: failure.message,
                    })}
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
            { title: t('v3.namespace.pages.graph.import.columnLine'), render: (_, item) => item.row.line, width: 48 },
            {
              title: t('v3.namespace.pages.graph.import.columnSource'),
              render: (_, item) => (
                <span>
                  {item.row.subject}{' '}
                  {item.subjectExistingId !== null ? (
                    <Tag color="blue">{t('v3.namespace.pages.graph.import.reuseExisting')}</Tag>
                  ) : (
                    <Tag color="green">{t('v3.namespace.pages.graph.import.willCreate')}</Tag>
                  )}
                </span>
              ),
            },
            {
              title: t('v3.namespace.pages.graph.import.columnRelation'),
              render: (_, item) => (
                <span>
                  {item.row.relation} {item.relationTypeId !== null && (
                  <Tag>{t('v3.namespace.pages.graph.import.willCreateRelation')}</Tag>
                )}
                </span>
              ),
            },
            {
              title: t('v3.namespace.pages.graph.import.columnTarget'),
              render: (_, item) => (
                <span>
                  {item.row.object}{' '}
                  {item.objectExistingId !== null ? (
                    <Tag color="blue">{t('v3.namespace.pages.graph.import.reuseExisting')}</Tag>
                  ) : (
                    <Tag color="green">{t('v3.namespace.pages.graph.import.willCreate')}</Tag>
                  )}
                </span>
              ),
            },
            {
              title: t('v3.namespace.pages.graph.import.columnStatus'),
              render: (_, item) => {
                const result = results[item.row.line]
                if (result?.ok) return <Tag color="green">{t('v3.namespace.pages.graph.import.imported')}</Tag>
                if (result !== undefined && !result.ok) {
                  return <Tag color="red">{t('v3.namespace.pages.graph.import.failed')}</Tag>
                }
                if (item.status === 'error') {
                  return (
                    <Tag color="red">
                      {t('v3.namespace.pages.graph.import.errorTag', {
                        errors: item.errors.join(t('v3.namespace.pages.graph.import.errorJoin')),
                      })}
                    </Tag>
                  )
                }
                return <Tag color="green">{t('v3.namespace.pages.graph.import.ready')}</Tag>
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
