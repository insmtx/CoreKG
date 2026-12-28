import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Alert, App, Button, Empty, Input, Select, Space, Tabs, Tag, Typography } from 'antd'
import { useTranslation } from 'react-i18next'
import type {
  EntityAliasResponse,
  EventRevisionResponse,
  FactRevisionResponse,
  GraphBulkAffected,
  GraphNodePatchRequest,
  GraphRelationPatchRequest,
  OntologyEffectiveViewDto,
  OntologyResolvedClassDto,
  OntologyResolvedPropertyDto,
} from '@corekg/contracts'
import {
  addNodeAlias,
  createNode,
  createRelation,
  deleteObject,
  deprecate,
  getNode,
  listNodeAliases,
  removeNodeAlias,
  updateNode,
  updateRelation,
  type GraphEdge,
  type GraphNode,
  type GraphNodeDetail,
  type GraphRelation,
} from '@/api/v3/domains/graph'
import { getGraphOntologyView } from '@/api/v3/domains/ontology'
import { HttpError } from '@/api/v3/client'
import type { GraphUndoEntry } from './useGraphUndo'
import { statusLabel } from '../../status'
import { graphPath } from './paths'
import {
  DeprecateModal,
  EventEditModal,
  EventPanel,
  FactEditModal,
  FactPanel,
  RevisionsPanel,
  RuleViolationAlert,
  TimelinePanel,
  fromDatetimeInput,
  ruleViolationsOf,
  toDatetimeInput,
  type RuleViolation,
} from './NodeKnowledge'

export function GraphInspector(props: {
  graphId: string
  namespaceId: string
  nodes: GraphNode[]
  selectedNode: GraphNode | null
  selectedRelation: GraphRelation | null
  edges: GraphEdge[]
  readOnly?: boolean
  onChanged: () => Promise<void> | void
  onRemoved: () => void
  onSelectRelation: (relation: GraphRelation) => void
  onRecordUndo?: (entry: GraphUndoEntry) => void
}) {
  const { graphId, selectedNode, selectedRelation } = props
  const { t } = useTranslation('pages')
  // Effective ontology for EOV-driven editing (task 2.6 ruling 6); null on
  // failure/unbound/legacy graphs → free JSON/text input keeps working.
  const [ontology, setOntology] = useState<OntologyEffectiveViewDto | null>(null)

  useEffect(() => {
    let cancelled = false
    getGraphOntologyView(graphId)
      .then((view) => {
        if (!cancelled) setOntology(view.current)
      })
      .catch(() => {
        if (!cancelled) setOntology(null)
      })
    return () => {
      cancelled = true
    }
  }, [graphId])

  if (selectedRelation !== null) {
    return (
      <RelationInspector
        graphId={graphId}
        relation={selectedRelation}
        nodes={props.nodes}
        edges={props.edges}
        readOnly={props.readOnly === true}
        onChanged={props.onChanged}
        onRemoved={props.onRemoved}
        onRecordUndo={props.onRecordUndo}
      />
    )
  }
  if (selectedNode !== null) {
    const nodeClass =
      ontology === null
        ? null
        : (ontology.classes.find(
            (cls) => cls.name === selectedNode.class || cls.key === selectedNode.class,
          ) ?? null)
    return (
      <NodeInspector
        graphId={graphId}
        namespaceId={props.namespaceId}
        node={selectedNode}
        nodes={props.nodes}
        ontologyClass={nodeClass}
        ontologyClasses={ontology?.classes ?? []}
        readOnly={props.readOnly === true}
        onChanged={props.onChanged}
        onRemoved={props.onRemoved}
        onSelectRelation={props.onSelectRelation}
        onRecordUndo={props.onRecordUndo}
      />
    )
  }
  return (
    <div className="p-6">
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={t('v3.namespace.pages.graph.inspector.emptyHint')}
      />
    </div>
  )
}

function NodeInspector(props: {
  graphId: string
  namespaceId: string
  node: GraphNode
  nodes: GraphNode[]
  ontologyClass: OntologyResolvedClassDto | null
  ontologyClasses: OntologyResolvedClassDto[]
  readOnly: boolean
  onChanged: () => Promise<void> | void
  onRemoved: () => void
  onSelectRelation: (relation: GraphRelation) => void
  onRecordUndo?: ((entry: GraphUndoEntry) => void) | undefined
}) {
  const { graphId, namespaceId, node, readOnly } = props
  const { t } = useTranslation('pages')
  const { message, modal } = App.useApp()
  const [detail, setDetail] = useState<GraphNodeDetail | null>(null)
  const [name, setName] = useState(node.name)
  const [classValue, setClassValue] = useState(node.class)
  const [visibilityValue, setVisibilityValue] = useState(node.visibility)
  const [classBlocked, setClassBlocked] = useState<GraphBulkAffected[] | null>(null)
  const [propertiesText, setPropertiesText] = useState(() => formatProperties(node.properties))
  const [saving, setSaving] = useState(false)
  const [aliases, setAliases] = useState<EntityAliasResponse[]>([])
  const [aliasInput, setAliasInput] = useState('')
  const [editingFact, setEditingFact] = useState<FactRevisionResponse | null>(null)
  const [editingEvent, setEditingEvent] = useState<EventRevisionResponse | null>(null)
  const [deprecateTarget, setDeprecateTarget] = useState<{
    kind: 'fact' | 'event'
    public_id: string
    version: number
  } | null>(null)
  const [ruleErrors, setRuleErrors] = useState<RuleViolation[] | null>(null)

  const reloadDetail = async () => {
    try {
      setDetail(await getNode(graphId, node.public_id))
    } catch (error) {
      message.error(
        error instanceof Error
          ? error.message
          : t('v3.namespace.pages.graph.common.loadNodeDetailFailed'),
      )
    }
  }

  const reloadAliases = async () => {
    try {
      setAliases((await listNodeAliases(node.public_id)).items)
    } catch (error) {
      message.error(
        error instanceof Error
          ? error.message
          : t('v3.namespace.pages.graph.inspector.loadAliasesFailed'),
      )
    }
  }

  useEffect(() => {
    setName(node.name)
    setClassValue(node.class)
    setVisibilityValue(node.visibility)
    setClassBlocked(null)
    setPropertiesText(formatProperties(node.properties))
    setDetail(null)
    setAliases([])
    setAliasInput('')
    setEditingFact(null)
    setEditingEvent(null)
    setDeprecateTarget(null)
    setRuleErrors(null)
    void reloadDetail()
    void reloadAliases()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graphId, node.public_id, node.version])

  const knowledgeSaved = async () => {
    setEditingFact(null)
    setEditingEvent(null)
    setDeprecateTarget(null)
    await reloadDetail()
    await props.onChanged()
  }

  const addAlias = async () => {
    const alias = aliasInput.trim()
    if (alias === '') return
    try {
      const created = await addNodeAlias(node.public_id, alias)
      let aliasId = created.public_id
      props.onRecordUndo?.({
        label: 'add alias',
        undo: async () => {
          await removeNodeAlias(node.public_id, aliasId)
        },
        redo: async () => {
          const again = await addNodeAlias(node.public_id, alias)
          aliasId = again.public_id
        },
      })
      message.success(t('v3.namespace.pages.graph.inspector.aliasAdded'))
      setAliasInput('')
      await reloadAliases()
    } catch (error) {
      message.error(
        error instanceof Error
          ? error.message
          : t('v3.namespace.pages.graph.inspector.addAliasFailed'),
      )
    }
  }

  const removeAlias = (alias: { public_id: string; alias: string }) => {
    modal.confirm({
      title: t('v3.namespace.pages.graph.inspector.removeAliasTitle', { alias: alias.alias }),
      okText: t('v3.namespace.pages.graph.inspector.remove'),
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await removeNodeAlias(node.public_id, alias.public_id)
          let removedId = alias.public_id
          props.onRecordUndo?.({
            label: 'remove alias',
            undo: async () => {
              const again = await addNodeAlias(node.public_id, alias.alias)
              removedId = again.public_id
            },
            redo: async () => {
              await removeNodeAlias(node.public_id, removedId)
            },
          })
          message.success(t('v3.namespace.pages.graph.inspector.aliasRemoved'))
          await reloadAliases()
        } catch (error) {
          message.error(
            error instanceof Error
              ? error.message
              : t('v3.namespace.pages.graph.inspector.removeAliasFailed'),
          )
        }
      },
    })
  }

  const save = async () => {
    let properties: Record<string, unknown>
    try {
      properties = parseProperties(
        propertiesText,
        t('v3.namespace.pages.graph.common.propertiesFormatInvalid'),
        t('v3.namespace.pages.graph.common.propertiesMustBeObject'),
      )
    } catch (error) {
      message.error(
        error instanceof Error
          ? error.message
          : t('v3.namespace.pages.graph.common.propertiesFormatInvalid'),
      )
      return
    }
    setSaving(true)
    try {
      // Only actually-changed class/visibility ride along (task 3.2 ruling 6).
      const patch: GraphNodePatchRequest = { name, properties }
      if (classValue !== node.class) patch.class = classValue
      if (visibilityValue !== node.visibility)
        patch.visibility = visibilityValue === 'restricted' ? 'restricted' : 'space'
      await updateNode(graphId, node.public_id, patch)
      const after: GraphNodePatchRequest = {
        name,
        properties,
        class: classValue,
        visibility: visibilityValue === 'restricted' ? 'restricted' : 'space',
      }
      props.onRecordUndo?.({
        label: 'update node',
        undo: async () => {
          await updateNode(graphId, node.public_id, {
            name: node.name,
            properties: node.properties,
            class: node.class,
            visibility: node.visibility === 'restricted' ? 'restricted' : 'space',
          })
        },
        redo: async () => {
          await updateNode(graphId, node.public_id, after)
        },
      })
      message.success(t('v3.namespace.pages.graph.inspector.nodeUpdated'))
      setRuleErrors(null)
      setClassBlocked(null)
      await props.onChanged()
      await reloadDetail()
    } catch (error) {
      const violations = ruleViolationsOf(error)
      if (violations !== null) setRuleErrors(violations)
      else if (error instanceof HttpError && error.code === 'class_change_blocked') {
        setClassBlocked(
          (error.details as { affected?: GraphBulkAffected[] } | undefined)?.affected ?? [],
        )
      } else
        message.error(
          error instanceof Error ? error.message : t('v3.namespace.pages.graph.common.updateFailed'),
        )
    } finally {
      setSaving(false)
    }
  }

  // Structured EOV property edits patch the JSON text so unknown properties
  // survive and the textarea stays the single source of truth (ruling 6).
  const patchProperty = (key: string, value: unknown) => {
    let current: Record<string, unknown>
    try {
      current = parseProperties(
        propertiesText,
        t('v3.namespace.pages.graph.common.propertiesFormatInvalid'),
        t('v3.namespace.pages.graph.common.propertiesMustBeObject'),
      )
    } catch {
      return
    }
    const next = { ...current }
    if (value === undefined) delete next[key]
    else next[key] = value
    setPropertiesText(Object.keys(next).length === 0 ? '{}' : JSON.stringify(next, null, 2))
  }

  let parsedProps: Record<string, unknown> | null = null
  if (props.ontologyClass !== null) {
    try {
      parsedProps = parseProperties(propertiesText, '', '')
    } catch {
      parsedProps = null
    }
  }

  const remove = () => {
    const relationCount = (detail?.outgoing.length ?? 0) + (detail?.incoming.length ?? 0)
    modal.confirm({
      title: t('v3.namespace.pages.graph.inspector.removeNodeTitle', { name: node.name }),
      content:
        relationCount > 0
          ? t('v3.namespace.pages.graph.inspector.removeNodeWithRelations', {
              count: relationCount,
            })
          : t('v3.namespace.pages.graph.inspector.removeNodeNoRelations'),
      okText: t('v3.namespace.pages.graph.inspector.remove'),
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await deprecate(graphId, {
            target_type: 'entity',
            target_public_id: node.public_id,
            reason: 'removed from canvas',
          })
          message.success(t('v3.namespace.pages.graph.inspector.nodeRemoved'))
          props.onRemoved()
        } catch (error) {
          message.error(
            error instanceof Error
              ? error.message
              : t('v3.namespace.pages.graph.common.removeFailed'),
          )
        }
      },
    })
  }

  // Ordinary hard delete (ruling 6); undo recreates from the before snapshot
  // with a NEW public_id — old ids are never restored (ruling 9.5).
  const hardDelete = () => {
    modal.confirm({
      title: t('v3.namespace.pages.graph.inspector.deleteNodeTitle', { name: node.name }),
      content: t('v3.namespace.pages.graph.inspector.deleteNodeContent'),
      okText: t('v3.namespace.pages.graph.inspector.delete'),
      okButtonProps: { danger: true },
      onOk: async () => {
        const snapshot = {
          tag_id: node.tag_id,
          name: node.name,
          properties: node.properties,
          class: node.class,
          visibility: node.visibility,
          aliases: aliases.map((alias) => alias.alias),
        }
        try {
          await deleteObject('entity', node.public_id)
          let currentId = node.public_id
          // Per-step progress so retrying a mid-undo failure skips completed
          // steps instead of creating duplicate nodes/aliases (M4).
          let recreatedId: string | null = null
          let attrsDone = false
          let aliasesDone = 0
          props.onRecordUndo?.({
            label: 'delete node',
            undo: async () => {
              if (recreatedId === null) {
                const recreated = await createNode(graphId, {
                  tag_id: snapshot.tag_id,
                  name: snapshot.name,
                  properties: snapshot.properties,
                })
                recreatedId = recreated.public_id
                currentId = recreatedId
                attrsDone =
                  snapshot.class === recreated.class && snapshot.visibility !== 'restricted'
              }
              if (!attrsDone) {
                await updateNode(graphId, recreatedId, {
                  class: snapshot.class,
                  visibility: snapshot.visibility === 'restricted' ? 'restricted' : 'space',
                })
                attrsDone = true
              }
              while (aliasesDone < snapshot.aliases.length) {
                await addNodeAlias(recreatedId, snapshot.aliases[aliasesDone]!)
                aliasesDone += 1
              }
            },
            redo: async () => {
              await deleteObject('entity', currentId)
              // The recreated object is gone; the next undo must recreate again.
              recreatedId = null
              attrsDone = false
              aliasesDone = 0
            },
          })
          message.success(t('v3.namespace.pages.graph.inspector.nodeDeleted'))
          props.onRemoved()
        } catch (error) {
          message.error(
            error instanceof Error
              ? error.message
              : t('v3.namespace.pages.graph.inspector.deleteFailed'),
          )
        }
      },
    })
  }

  const nodeName = (publicId: string) =>
    props.nodes.find((item) => item.public_id === publicId)?.name ?? publicId

  const overview = (
    <div className="flex flex-col gap-4">
      {readOnly ? (
        <>
          <div>
            <div className="text-small text-[var(--color-text-tertiary)]">
              {t('v3.namespace.pages.graph.common.name')}
            </div>
            <div>{node.name}</div>
          </div>
          <div>
            <div className="text-small text-[var(--color-text-tertiary)]">
              {t('v3.namespace.pages.graph.common.properties')}
            </div>
            <pre className="mt-1 rounded bg-[var(--color-bg-page)] p-2 text-small">
              {propertiesText}
            </pre>
          </div>
        </>
      ) : (
        <>
          {ruleErrors !== null && <RuleViolationAlert violations={ruleErrors} />}
          {classBlocked !== null && (
            <Alert
              type="error"
              showIcon
              message={t('v3.namespace.pages.graph.inspector.classChangeBlocked')}
              description={
                <ul className="flex flex-col gap-1">
                  {classBlocked.map((item, index) => (
                    <li key={index}>
                      <Tag color="red">{item.target_type}</Tag>
                      {item.public_id}
                      <span className="ml-2 text-[var(--color-text-tertiary)]">
                        {item.reasons.join('；')}
                      </span>
                    </li>
                  ))}
                </ul>
              }
            />
          )}
          <label className="text-small text-[var(--color-text-tertiary)]">
            {t('v3.namespace.pages.graph.common.name')}
            <Input className="mt-1" value={name} onChange={(event) => setName(event.target.value)} />
          </label>
          <label className="text-small text-[var(--color-text-tertiary)]">
            {t('v3.namespace.pages.graph.common.nodeType')}
            {props.ontologyClasses.length > 0 ? (
              <Select
                className="mt-1 w-full"
                showSearch
                optionFilterProp="label"
                value={classValue}
                onChange={setClassValue}
                options={[
                  ...props.ontologyClasses
                    .filter((cls) => !cls.deprecated)
                    .map((cls) => ({ value: cls.name, label: cls.name })),
                  ...(props.ontologyClasses.some((cls) => cls.name === node.class)
                    ? []
                    : [{ value: node.class, label: node.class }]),
                ]}
              />
            ) : (
              <Input
                className="mt-1"
                value={classValue}
                onChange={(event) => setClassValue(event.target.value)}
              />
            )}
          </label>
          <label className="text-small text-[var(--color-text-tertiary)]">
            {t('v3.namespace.pages.graph.common.visibility')}
            <Select
              className="mt-1 w-full"
              value={visibilityValue === 'restricted' ? 'restricted' : 'space'}
              onChange={setVisibilityValue}
              options={[
                { value: 'space', label: t('v3.namespace.pages.graph.common.visibilitySpace') },
                {
                  value: 'restricted',
                  label: t('v3.namespace.pages.graph.common.visibilityRestricted'),
                },
              ]}
            />
          </label>
          {props.ontologyClass !== null && parsedProps !== null && (
            <EovPropertyFields
              ontologyClass={props.ontologyClass}
              properties={parsedProps}
              onPatch={patchProperty}
            />
          )}
          <label className="text-small text-[var(--color-text-tertiary)]">
            {t('v3.namespace.pages.graph.inspector.propertiesJson')}
            <Input.TextArea
              className="mt-1"
              rows={5}
              value={propertiesText}
              onChange={(event) => setPropertiesText(event.target.value)}
            />
          </label>
          <Space>
            <Button
              type="primary"
              loading={saving}
              disabled={name.trim() === ''}
              onClick={() => void save()}
            >
              {t('v3.namespace.pages.graph.common.save')}
            </Button>
            <Button danger onClick={remove}>
              {t('v3.namespace.pages.graph.inspector.removeNode')}
            </Button>
            <Button danger onClick={hardDelete}>
              {t('v3.namespace.pages.graph.inspector.deleteNode')}
            </Button>
          </Space>
        </>
      )}

      <div>
        <div className="mb-1 flex items-center justify-between">
          <Typography.Text strong>{t('v3.namespace.pages.graph.inspector.aliases')}</Typography.Text>
          <Link
            to={`${graphPath(namespaceId, 'resolutions', graphId)}&entity=${encodeURIComponent(node.public_id)}`}
          >
            {t('v3.namespace.pages.graph.inspector.operationHistory')}
          </Link>
        </div>
        {aliases.length === 0 ? (
          <p className="text-small text-[var(--color-text-tertiary)]">
            {t('v3.namespace.pages.graph.inspector.noAliases')}
          </p>
        ) : (
          <ul className="flex flex-col gap-1 text-body">
            {aliases.map((alias) => (
              <li key={alias.public_id} className="flex items-center justify-between gap-2">
                <span>
                  {alias.alias} <Tag>{alias.source}</Tag>
                </span>
                {!readOnly && (
                  <Button size="small" danger type="text" onClick={() => removeAlias(alias)}>
                    {t('v3.namespace.pages.graph.inspector.removeAlias')}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {!readOnly && (
          <Space.Compact className="mt-1 w-full">
            <Input
              placeholder={t('v3.namespace.pages.graph.inspector.aliasPlaceholder')}
              value={aliasInput}
              onChange={(event) => setAliasInput(event.target.value)}
              onPressEnter={() => void addAlias()}
            />
            <Button onClick={() => void addAlias()} disabled={aliasInput.trim() === ''}>
              {t('v3.namespace.pages.graph.inspector.addAlias')}
            </Button>
          </Space.Compact>
        )}
      </div>

      {detail !== null && (
        <div>
          <Typography.Text strong>{t('v3.namespace.pages.graph.inspector.relations')}</Typography.Text>
          {detail.outgoing.length + detail.incoming.length === 0 ? (
            <p className="mt-1 text-small text-[var(--color-text-tertiary)]">
              {t('v3.namespace.pages.graph.inspector.noRelations')}
            </p>
          ) : (
            <ul className="mt-1 flex flex-col gap-1 text-body">
              {detail.outgoing.map((relation) => (
                <li key={relation.public_id}>
                  <a onClick={() => props.onSelectRelation(relation)}>
                    {relation.type} → {nodeName(relation.object)}
                  </a>
                </li>
              ))}
              {detail.incoming.map((relation) => (
                <li key={relation.public_id}>
                  <a onClick={() => props.onSelectRelation(relation)}>
                    {nodeName(relation.subject)} → {relation.type}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )

  return (
    <div className="flex flex-col gap-4 p-4">
      <div>
        <div className="mb-1 flex items-center gap-2">
          <Typography.Text strong>{t('v3.namespace.pages.graph.inspector.node')}</Typography.Text>
          <Tag>{node.class}</Tag>
          <Tag color={node.visibility === 'restricted' ? 'gold' : 'default'}>
            {node.visibility === 'restricted'
              ? t('v3.namespace.pages.graph.common.visibilityRestricted')
              : t('v3.namespace.pages.graph.common.visibilitySpace')}
          </Tag>
          <Tag color={node.status === 'published' ? 'green' : 'gold'}>{statusLabel(node.status)}</Tag>
          <span className="text-small text-[var(--color-text-tertiary)]">
            {t('v3.namespace.pages.graph.common.version', { version: node.version })}
          </span>
        </div>
      </div>
      <Tabs
        size="small"
        items={[
          {
            key: 'overview',
            label: t('v3.namespace.pages.graph.inspector.tabOverview'),
            children: overview,
          },
          {
            key: 'facts',
            label: t('v3.namespace.pages.graph.inspector.tabFacts'),
            children: (
              <FactPanel
                facts={detail?.facts ?? []}
                readOnly={readOnly}
                onEdit={setEditingFact}
                onDeprecate={(fact) =>
                  setDeprecateTarget({ kind: 'fact', public_id: fact.public_id, version: fact.version })
                }
              />
            ),
          },
          {
            key: 'events',
            label: t('v3.namespace.pages.graph.inspector.tabEvents'),
            children: (
              <EventPanel
                events={detail?.events ?? []}
                readOnly={readOnly}
                onEdit={setEditingEvent}
                onDeprecate={(event) =>
                  setDeprecateTarget({ kind: 'event', public_id: event.public_id, version: event.version })
                }
              />
            ),
          },
          {
            key: 'revisions',
            label: t('v3.namespace.pages.graph.inspector.tabRevisions'),
            children: <RevisionsPanel namespaceId={namespaceId} subjectId={node.public_id} />,
          },
          {
            key: 'timeline',
            label: t('v3.namespace.pages.graph.inspector.tabTimeline'),
            children: <TimelinePanel graphId={graphId} nodeId={node.public_id} />,
          },
          {
            key: 'evidence',
            label: t('v3.namespace.pages.graph.inspector.tabEvidence'),
            children:
              detail === null || detail.evidence.length === 0 ? (
                <p className="text-small text-[var(--color-text-tertiary)]">
                  {t('v3.namespace.pages.graph.inspector.noEvidence')}
                </p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {detail.evidence.map((item) => (
                    <li
                      key={item.public_id}
                      className="rounded bg-[var(--color-bg-page)] p-2 text-small"
                    >
                      {item.content}
                      {item.page === null ? null : (
                        <span className="ml-2 text-[var(--color-text-tertiary)]">
                          {t('v3.namespace.pages.graph.common.pageNumber', { page: item.page })}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              ),
          },
        ]}
      />
      <FactEditModal
        namespaceId={namespaceId}
        fact={editingFact}
        subjectClass={props.ontologyClass}
        onClose={() => setEditingFact(null)}
        onSaved={knowledgeSaved}
      />
      <EventEditModal
        namespaceId={namespaceId}
        event={editingEvent}
        subjectClassName={props.ontologyClass?.name ?? node.class}
        onClose={() => setEditingEvent(null)}
        onSaved={knowledgeSaved}
      />
      <DeprecateModal
        kind={deprecateTarget?.kind ?? 'fact'}
        namespaceId={namespaceId}
        target={deprecateTarget}
        onClose={() => setDeprecateTarget(null)}
        onSaved={knowledgeSaved}
      />
    </div>
  )
}

function RelationInspector(props: {
  graphId: string
  relation: GraphRelation
  nodes: GraphNode[]
  edges: GraphEdge[]
  readOnly: boolean
  onChanged: () => Promise<void> | void
  onRemoved: () => void
  onRecordUndo?: ((entry: GraphUndoEntry) => void) | undefined
}) {
  const { graphId, relation, readOnly } = props
  const { t } = useTranslation('pages')
  const { message, modal } = App.useApp()
  const [typeId, setTypeId] = useState(relation.type_id)
  const [visibilityValue, setVisibilityValue] = useState(relation.visibility)
  const [propertiesText, setPropertiesText] = useState(() => formatProperties(relation.properties))
  const [validFrom, setValidFrom] = useState(relation.valid_from.slice(0, 10))
  const [validTo, setValidTo] = useState(relation.valid_to ? relation.valid_to.slice(0, 10) : '')
  const [saving, setSaving] = useState(false)
  const [ruleErrors, setRuleErrors] = useState<RuleViolation[] | null>(null)

  useEffect(() => {
    setTypeId(relation.type_id)
    setVisibilityValue(relation.visibility)
    setPropertiesText(formatProperties(relation.properties))
    setValidFrom(relation.valid_from.slice(0, 10))
    setValidTo(relation.valid_to ? relation.valid_to.slice(0, 10) : '')
    setRuleErrors(null)
  }, [relation.public_id, relation.version, relation.type_id, relation.visibility, relation.properties, relation.valid_from, relation.valid_to])

  const save = async () => {
    let properties: Record<string, unknown>
    try {
      properties = parseProperties(
        propertiesText,
        t('v3.namespace.pages.graph.common.propertiesFormatInvalid'),
        t('v3.namespace.pages.graph.common.propertiesMustBeObject'),
      )
    } catch (error) {
      message.error(
        error instanceof Error
          ? error.message
          : t('v3.namespace.pages.graph.common.propertiesFormatInvalid'),
      )
      return
    }
    setSaving(true)
    try {
      const patch: GraphRelationPatchRequest = {
        type_id: typeId,
        properties,
        valid_from: new Date(`${validFrom}T00:00:00.000Z`).toISOString(),
        valid_to: validTo === '' ? null : new Date(`${validTo}T00:00:00.000Z`).toISOString(),
      }
      if (visibilityValue !== relation.visibility)
        patch.visibility = visibilityValue === 'restricted' ? 'restricted' : 'space'
      await updateRelation(graphId, relation.public_id, patch)
      const after: GraphRelationPatchRequest = {
        ...patch,
        visibility: visibilityValue === 'restricted' ? 'restricted' : 'space',
      }
      props.onRecordUndo?.({
        label: 'update relation',
        undo: async () => {
          await updateRelation(graphId, relation.public_id, {
            type_id: relation.type_id,
            properties: relation.properties,
            valid_from: relation.valid_from,
            valid_to: relation.valid_to,
            visibility: relation.visibility === 'restricted' ? 'restricted' : 'space',
          })
        },
        redo: async () => {
          await updateRelation(graphId, relation.public_id, after)
        },
      })
      message.success(t('v3.namespace.pages.graph.inspector.relationUpdated'))
      setRuleErrors(null)
      await props.onChanged()
    } catch (error) {
      const violations = ruleViolationsOf(error)
      if (violations !== null) setRuleErrors(violations)
      else
        message.error(
          error instanceof Error ? error.message : t('v3.namespace.pages.graph.common.updateFailed'),
        )
    } finally {
      setSaving(false)
    }
  }

  const remove = () => {
    modal.confirm({
      title: t('v3.namespace.pages.graph.inspector.removeRelationTitle'),
      content: t('v3.namespace.pages.graph.inspector.removeRelationContent'),
      okText: t('v3.namespace.pages.graph.inspector.remove'),
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await deprecate(graphId, {
            target_type: 'relation',
            target_public_id: relation.public_id,
            reason: 'removed from canvas',
          })
          message.success(t('v3.namespace.pages.graph.inspector.relationRemoved'))
          props.onRemoved()
        } catch (error) {
          message.error(
            error instanceof Error
              ? error.message
              : t('v3.namespace.pages.graph.common.removeFailed'),
          )
        }
      },
    })
  }

  const hardDelete = () => {
    modal.confirm({
      title: t('v3.namespace.pages.graph.inspector.deleteRelationTitle'),
      content: t('v3.namespace.pages.graph.inspector.deleteRelationContent'),
      okText: t('v3.namespace.pages.graph.inspector.delete'),
      okButtonProps: { danger: true },
      onOk: async () => {
        const snapshot = {
          type_id: relation.type_id,
          subject: relation.subject,
          object: relation.object,
          properties: relation.properties,
          valid_from: relation.valid_from,
          valid_to: relation.valid_to,
          visibility: relation.visibility,
        }
        try {
          await deleteObject('relation', relation.public_id)
          let currentId = relation.public_id
          // Per-step progress keeps retry after a mid-undo failure idempotent (M4).
          let recreatedId: string | null = null
          props.onRecordUndo?.({
            label: 'delete relation',
            undo: async () => {
              if (recreatedId === null) {
                const recreated = await createRelation(graphId, {
                  type_id: snapshot.type_id,
                  subject: snapshot.subject,
                  object: snapshot.object,
                  properties: snapshot.properties,
                  valid_from: snapshot.valid_from,
                  valid_to: snapshot.valid_to,
                })
                recreatedId = recreated.public_id
                currentId = recreatedId
              }
              if (snapshot.visibility === 'restricted') {
                await updateRelation(graphId, recreatedId, { visibility: 'restricted' })
              }
            },
            redo: async () => {
              await deleteObject('relation', currentId)
              // The recreated relation is gone; the next undo must recreate again.
              recreatedId = null
            },
          })
          message.success(t('v3.namespace.pages.graph.inspector.relationDeleted'))
          props.onRemoved()
        } catch (error) {
          message.error(
            error instanceof Error
              ? error.message
              : t('v3.namespace.pages.graph.inspector.deleteFailed'),
          )
        }
      },
    })
  }

  const nodeName = (publicId: string) =>
    props.nodes.find((item) => item.public_id === publicId)?.name ?? publicId
  const relationTypeName =
    props.edges.find((edge) => edge.edge_id === relation.type_id)?.name ?? String(relation.type_id)

  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex items-center gap-2">
        <Typography.Text strong>{t('v3.namespace.pages.graph.inspector.relation')}</Typography.Text>
        <Tag color={relation.visibility === 'restricted' ? 'gold' : 'default'}>
          {relation.visibility === 'restricted'
            ? t('v3.namespace.pages.graph.common.visibilityRestricted')
            : t('v3.namespace.pages.graph.common.visibilitySpace')}
        </Tag>
        <Tag color={relation.status === 'published' ? 'green' : 'gold'}>{statusLabel(relation.status)}</Tag>
        <span className="text-small text-[var(--color-text-tertiary)]">
          {t('v3.namespace.pages.graph.common.version', { version: relation.version })}
        </span>
      </div>
      <div className="text-body">
        {nodeName(relation.subject)} → {nodeName(relation.object)}
      </div>
      {readOnly ? (
        <>
          <div>
            <div className="text-small text-[var(--color-text-tertiary)]">
              {t('v3.namespace.pages.graph.common.relationType')}
            </div>
            <div>{relationTypeName}</div>
          </div>
          <div>
            <div className="text-small text-[var(--color-text-tertiary)]">
              {t('v3.namespace.pages.graph.common.properties')}
            </div>
            <pre className="mt-1 rounded bg-[var(--color-bg-page)] p-2 text-small">
              {propertiesText}
            </pre>
          </div>
          <div className="text-small text-[var(--color-text-secondary)]">
            {t('v3.namespace.pages.graph.inspector.validFrom')}: {validFrom}
            {validTo === '' ? '' : ` · ${t('v3.namespace.pages.graph.inspector.validTo')}: ${validTo}`}
          </div>
        </>
      ) : (
        <>
          {ruleErrors !== null && <RuleViolationAlert violations={ruleErrors} />}
          <label className="text-small text-[var(--color-text-tertiary)]">
            {t('v3.namespace.pages.graph.common.relationType')}
            <Select
              className="mt-1 w-full"
              value={typeId}
              onChange={setTypeId}
              options={props.edges.map((edge) => ({ value: edge.edge_id, label: edge.name }))}
            />
          </label>
          <label className="text-small text-[var(--color-text-tertiary)]">
            {t('v3.namespace.pages.graph.common.visibility')}
            <Select
              className="mt-1 w-full"
              value={visibilityValue === 'restricted' ? 'restricted' : 'space'}
              onChange={setVisibilityValue}
              options={[
                { value: 'space', label: t('v3.namespace.pages.graph.common.visibilitySpace') },
                {
                  value: 'restricted',
                  label: t('v3.namespace.pages.graph.common.visibilityRestricted'),
                },
              ]}
            />
          </label>
          <label className="text-small text-[var(--color-text-tertiary)]">
            {t('v3.namespace.pages.graph.inspector.propertiesJson')}
            <Input.TextArea
              className="mt-1"
              rows={4}
              value={propertiesText}
              onChange={(event) => setPropertiesText(event.target.value)}
            />
          </label>
          <div className="flex gap-2">
            <label className="flex-1 text-small text-[var(--color-text-tertiary)]">
              {t('v3.namespace.pages.graph.inspector.validFrom')}
              <Input
                className="mt-1"
                type="date"
                value={validFrom}
                onChange={(event) => setValidFrom(event.target.value)}
              />
            </label>
            <label className="flex-1 text-small text-[var(--color-text-tertiary)]">
              {t('v3.namespace.pages.graph.inspector.validTo')}
              <Input
                className="mt-1"
                type="date"
                value={validTo}
                onChange={(event) => setValidTo(event.target.value)}
              />
            </label>
          </div>
          <Space>
            <Button type="primary" loading={saving} onClick={() => void save()}>
              {t('v3.namespace.pages.graph.common.save')}
            </Button>
            <Button danger onClick={remove}>
              {t('v3.namespace.pages.graph.inspector.removeRelation')}
            </Button>
            <Button danger onClick={hardDelete}>
              {t('v3.namespace.pages.graph.inspector.deleteRelation')}
            </Button>
          </Space>
        </>
      )}
    </div>
  )
}

function formatProperties(properties: Record<string, unknown>): string {
  return Object.keys(properties).length === 0 ? '{}' : JSON.stringify(properties, null, 2)
}

/** Typed controls for the EOV class properties; patches one key at a time. */
function EovPropertyFields(props: {
  ontologyClass: OntologyResolvedClassDto
  properties: Record<string, unknown>
  onPatch: (key: string, value: unknown) => void
}) {
  const { t } = useTranslation('pages')
  const { ontologyClass, properties, onPatch } = props
  return (
    <div className="flex flex-col gap-2">
      <Typography.Text strong>
        {t('v3.namespace.pages.graph.inspector.eovProperties')}
      </Typography.Text>
      {ontologyClass.properties.map((property: OntologyResolvedPropertyDto) => {
        const raw = properties[property.key]
        const label = (
          <span className="text-small text-[var(--color-text-tertiary)]">
            {property.key} ({property.name})
            {property.required && (
              <Tag color="red" className="ml-1">
                {t('v3.namespace.pages.graph.common.required')}
              </Tag>
            )}
          </span>
        )
        const enumValues = property.enum_values ?? null
        if (enumValues !== null && enumValues.length > 0) {
          return (
            <label key={property.key} className="flex flex-col gap-1">
              {label}
              <Select
                allowClear
                value={raw === undefined || raw === null ? undefined : String(raw)}
                onChange={(next) => onPatch(property.key, next)}
                options={enumValues.map((item) => ({ value: String(item), label: String(item) }))}
                aria-label={property.key}
              />
            </label>
          )
        }
        if (property.type === 'bool') {
          return (
            <label key={property.key} className="flex flex-col gap-1">
              {label}
              <Select
                allowClear
                value={raw === undefined || raw === null ? undefined : String(raw)}
                onChange={(next) =>
                  onPatch(property.key, next === undefined ? undefined : next === 'true')
                }
                options={[
                  { value: 'true', label: 'true' },
                  { value: 'false', label: 'false' },
                ]}
                aria-label={property.key}
              />
            </label>
          )
        }
        if (property.type === 'time') {
          return (
            <label key={property.key} className="flex flex-col gap-1">
              {label}
              <Input
                type="datetime-local"
                value={typeof raw === 'string' ? toDatetimeInput(raw) : ''}
                onChange={(event) =>
                  onPatch(
                    property.key,
                    event.target.value === '' ? undefined : fromDatetimeInput(event.target.value),
                  )
                }
                aria-label={property.key}
              />
            </label>
          )
        }
        return (
          <label key={property.key} className="flex flex-col gap-1">
            {label}
            <Input
              type={property.type === 'number' ? 'number' : 'text'}
              value={raw === undefined || raw === null ? '' : String(raw)}
              onChange={(event) => {
                const text = event.target.value
                if (text === '') {
                  onPatch(property.key, undefined)
                } else if (property.type === 'number') {
                  const parsed = Number(text)
                  if (!Number.isNaN(parsed)) onPatch(property.key, parsed)
                } else {
                  onPatch(property.key, text)
                }
              }}
              aria-label={property.key}
            />
          </label>
        )
      })}
    </div>
  )
}

function parseProperties(raw: string, formatMessage: string, objectMessage: string): Record<string, unknown> {
  if (raw.trim() === '') return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error(formatMessage)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(objectMessage)
  }
  return parsed as Record<string, unknown>
}
