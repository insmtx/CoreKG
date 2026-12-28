import { useCallback, useEffect, useState } from 'react'
import { Alert, App, Button, Empty, Input, Modal, Select, Space, Table, Tag, Typography } from 'antd'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type {
  EventRevisionResponse,
  FactRevisionResponse,
  FactValueDto,
  NodeTimelineResponse,
  OntologyResolvedClassDto,
} from '@corekg/contracts'
import {
  deprecateEvent,
  deprecateFact,
  getEvent,
  getFact,
  getNodeTimeline,
  listEventRevisions,
  listFactRevisions,
  updateEvent,
  updateFact,
} from '@/api/v3/domains/graph'
import { HttpError } from '@/api/v3/client'
import { statusLabel } from '../../status'

const K = 'v3.namespace.pages.graph.knowledge'

export function formatFactValue(value: FactValueDto): string {
  if (value.type === 'time') return new Date(String(value.value)).toLocaleString()
  return String(value.value)
}

function isVersionConflict(error: unknown): boolean {
  return error instanceof HttpError && error.code === 'version_conflict'
}

// datetime-local editors work in UTC so the exact instant the server sent is
// preserved on save (no local-timezone drift, no midnight truncation).
export function toDatetimeInput(iso: string): string {
  if (iso.slice(20, 23) !== '000') return iso.slice(0, 23)
  if (iso.slice(17, 19) !== '00') return iso.slice(0, 19)
  return iso.slice(0, 16)
}

export function fromDatetimeInput(value: string): string {
  return new Date(`${value.length === 16 ? `${value}:00` : value}Z`).toISOString()
}

function changeKindLabel(kind: FactRevisionResponse['change_kind'], t: TFunction<'pages'>): string {
  return t(`${K}.changeKind.${kind}`)
}

function validityText(from: string, to: string | null, present: string): string {
  return `${from.slice(0, 10)} ~ ${to === null ? present : to.slice(0, 10)}`
}

/** Current-cognition facts of the node (from node detail); edit/deprecate open modals. */
export function FactPanel(props: {
  facts: FactRevisionResponse[]
  readOnly: boolean
  onEdit: (fact: FactRevisionResponse) => void
  onDeprecate: (fact: FactRevisionResponse) => void
}) {
  const { t } = useTranslation('pages')
  if (props.facts.length === 0) {
    return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t(`${K}.noFacts`)} />
  }
  return (
    <ul className="flex flex-col gap-2">
      {props.facts.map((fact) => (
        <li key={`${fact.public_id}-${fact.version}`} className="rounded bg-[var(--color-bg-page)] p-2 text-small">
          <div className="flex items-center justify-between gap-2">
            <span>
              <Typography.Text strong>{fact.predicate}</Typography.Text> = {formatFactValue(fact.value)}
            </span>
            <Space size={4}>
              <Tag color={fact.status === 'published' ? 'green' : 'gold'}>{statusLabel(fact.status)}</Tag>
              {!props.readOnly && fact.status === 'published' && (
                <>
                  <Button size="small" type="text" onClick={() => props.onEdit(fact)}>
                    {t(`${K}.edit`)}
                  </Button>
                  <Button size="small" type="text" danger onClick={() => props.onDeprecate(fact)}>
                    {t(`${K}.deprecate`)}
                  </Button>
                </>
              )}
            </Space>
          </div>
          <div className="mt-1 text-[var(--color-text-tertiary)]">
            {validityText(fact.valid_from, fact.valid_to, t(`${K}.present`))} ·{' '}
            {t('v3.namespace.pages.graph.common.version', { version: fact.version })}
          </div>
        </li>
      ))}
    </ul>
  )
}

export function EventPanel(props: {
  events: EventRevisionResponse[]
  readOnly: boolean
  onEdit: (event: EventRevisionResponse) => void
  onDeprecate: (event: EventRevisionResponse) => void
}) {
  const { t } = useTranslation('pages')
  if (props.events.length === 0) {
    return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t(`${K}.noEvents`)} />
  }
  return (
    <ul className="flex flex-col gap-2">
      {props.events.map((event) => (
        <li key={`${event.public_id}-${event.version}`} className="rounded bg-[var(--color-bg-page)] p-2 text-small">
          <div className="flex items-center justify-between gap-2">
            <span>
              <Typography.Text strong>{event.event_type}</Typography.Text> ·{' '}
              {new Date(event.occurred_at).toLocaleString()}
            </span>
            <Space size={4}>
              <Tag color={event.status === 'published' ? 'green' : 'gold'}>{statusLabel(event.status)}</Tag>
              {!props.readOnly && event.status === 'published' && (
                <>
                  <Button size="small" type="text" onClick={() => props.onEdit(event)}>
                    {t(`${K}.edit`)}
                  </Button>
                  <Button size="small" type="text" danger onClick={() => props.onDeprecate(event)}>
                    {t(`${K}.deprecate`)}
                  </Button>
                </>
              )}
            </Space>
          </div>
          <div className="mt-1 text-[var(--color-text-tertiary)]">
            {t('v3.namespace.pages.graph.common.version', { version: event.version })}
          </div>
        </li>
      ))}
    </ul>
  )
}

/** Stale-version alert: explain what happened and offer reloading the latest row. */
function StaleAlert(props: { onReload: () => Promise<void> }) {
  const { t } = useTranslation('pages')
  const [busy, setBusy] = useState(false)
  return (
    <Alert
      className="mb-3"
      type="warning"
      showIcon
      message={t(`${K}.versionConflict`)}
      action={
        <Button
          size="small"
          loading={busy}
          onClick={() => {
            setBusy(true)
            void props.onReload().finally(() => setBusy(false))
          }}
        >
          {t(`${K}.reloadLatest`)}
        </Button>
      }
    />
  )
}

/** One 422 `ontology_rule_violation` detail entry (task 2.1 write gate). */
export interface RuleViolation {
  rule_id?: number
  rule_kind?: string
  message?: string
  field?: string
  object?: { type?: string; public_id?: string }
}

/** Rule-violation details from a write 422; null for any other error. */
export function ruleViolationsOf(error: unknown): RuleViolation[] | null {
  if (!(error instanceof HttpError) || error.code !== 'ontology_rule_violation') return null
  return (error.details as { violations?: RuleViolation[] } | undefined)?.violations ?? []
}

/** In-modal rule error list (task 2.6 ruling 6): more than a toast. */
export function RuleViolationAlert(props: { violations: RuleViolation[] }) {
  const { t } = useTranslation('pages')
  return (
    <Alert
      className="mb-3"
      type="error"
      showIcon
      message={t(`${K}.ruleViolation`)}
      description={
        <ul className="flex flex-col gap-1">
          {props.violations.map((violation, index) => (
            <li key={index}>
              <Tag color="red">{violation.rule_kind ?? '-'}</Tag>
              {violation.field !== undefined && violation.field !== '' ? `${violation.field}: ` : ''}
              {violation.message ?? t(`${K}.ruleViolation`)}
              {violation.rule_id !== undefined ? ` (#${violation.rule_id})` : ''}
            </li>
          ))}
        </ul>
      }
    />
  )
}

export function FactEditModal(props: {
  namespaceId: string
  fact: FactRevisionResponse | null
  /** EOV class of the subject node; drives type/enum semantics when present. */
  subjectClass?: OntologyResolvedClassDto | null
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const { fact } = props
  const [version, setVersion] = useState(1)
  const [type, setType] = useState<FactValueDto['type']>('string')
  const [valueText, setValueText] = useState('')
  const [validFrom, setValidFrom] = useState('')
  const [validTo, setValidTo] = useState('')
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [stale, setStale] = useState(false)
  const [ruleErrors, setRuleErrors] = useState<RuleViolation[] | null>(null)

  // EOV property for this predicate (task 2.6 ruling 6); free input without it.
  const property =
    fact === null
      ? null
      : (props.subjectClass?.properties.find(
          (item) => item.key === fact.predicate || item.name === fact.predicate,
        ) ?? null)
  const effectiveType = property?.type ?? type
  const enumValues = property?.enum_values ?? null

  const fill = useCallback((row: {
    version: number
    value: FactValueDto
    valid_from: string
    valid_to: string | null
  }) => {
    setVersion(row.version)
    setType(row.value.type)
    setValueText(
      row.value.type === 'time' ? toDatetimeInput(String(row.value.value)) : String(row.value.value),
    )
    setValidFrom(toDatetimeInput(row.valid_from))
    setValidTo(row.valid_to === null ? '' : toDatetimeInput(row.valid_to))
    setStale(false)
    setRuleErrors(null)
  }, [])

  useEffect(() => {
    if (fact === null) return
    fill(fact)
    setReason('')
  }, [fact, fill])

  const reloadLatest = async () => {
    if (fact === null) return
    const detail = await getFact(props.namespaceId, fact.public_id)
    fill(detail.fact)
  }

  const submit = async () => {
    if (fact === null) return
    let value: FactValueDto
    if (effectiveType === 'number') {
      const parsed = Number(valueText)
      if (valueText.trim() === '' || Number.isNaN(parsed)) {
        message.error(t(`${K}.invalidNumber`))
        return
      }
      value = { type: effectiveType, value: parsed }
    } else if (effectiveType === 'time') {
      if (valueText === '') {
        message.error(t(`${K}.invalidTime`))
        return
      }
      value = { type: effectiveType, value: fromDatetimeInput(valueText) }
    } else if (effectiveType === 'bool') {
      value = { type: effectiveType, value: valueText === 'true' }
    } else {
      value = { type: effectiveType, value: valueText }
    }
    setSaving(true)
    try {
      await updateFact(fact.public_id, {
        namespace_id: props.namespaceId,
        version,
        value,
        valid_from: fromDatetimeInput(validFrom),
        valid_to: validTo === '' ? null : fromDatetimeInput(validTo),
        ...(reason.trim() === '' ? {} : { reason: reason.trim() }),
      })
      message.success(t(`${K}.factUpdated`))
      await props.onSaved()
    } catch (error) {
      const violations = ruleViolationsOf(error)
      if (violations !== null) setRuleErrors(violations)
      else if (isVersionConflict(error)) setStale(true)
      else message.error(error instanceof Error ? error.message : t(`${K}.saveFailed`))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title={t(`${K}.editFactTitle`)}
      open={fact !== null}
      onCancel={props.onClose}
      okText={t('v3.namespace.pages.graph.common.save')}
      confirmLoading={saving}
      okButtonProps={{ disabled: validFrom === '' }}
      onOk={() => void submit()}
      destroyOnHidden
    >
      <div className="mt-4 flex flex-col gap-3">
        {stale && <StaleAlert onReload={reloadLatest} />}
        {ruleErrors !== null && <RuleViolationAlert violations={ruleErrors} />}
        <label className="text-small text-[var(--color-text-tertiary)]">
          {t(`${K}.valueType`)}
          <Select
            className="mt-1 w-full"
            value={effectiveType}
            disabled={property !== null}
            onChange={(next) => {
              setType(next)
              setValueText(next === 'bool' ? 'true' : '')
            }}
            options={(['string', 'number', 'time', 'bool'] as const).map((item) => ({
              value: item,
              label: t(`${K}.type.${item}`),
            }))}
          />
        </label>
        {property !== null && (
          <p className="text-small text-[var(--color-text-tertiary)]">
            {property.key} ({property.name}): {property.type}
            {property.required ? ` · ${t('v3.namespace.pages.graph.common.required')}` : ''}
            {enumValues !== null && enumValues.length > 0 ? ` · ${t(`${K}.enumHint`)}` : ''}
          </p>
        )}
        <label className="text-small text-[var(--color-text-tertiary)]">
          {t(`${K}.value`)}
          {enumValues !== null && enumValues.length > 0 ? (
            <Select
              className="mt-1 w-full"
              allowClear
              value={valueText === '' ? undefined : valueText}
              onChange={(next) => setValueText(next ?? '')}
              options={enumValues.map((item) => ({ value: String(item), label: String(item) }))}
              aria-label={t(`${K}.value`)}
            />
          ) : effectiveType === 'bool' ? (
            <Select
              className="mt-1 w-full"
              value={valueText === 'true' ? 'true' : 'false'}
              onChange={setValueText}
              options={[
                { value: 'true', label: 'true' },
                { value: 'false', label: 'false' },
              ]}
            />
          ) : (
            <Input
              className="mt-1"
              type={effectiveType === 'time' ? 'datetime-local' : effectiveType === 'number' ? 'number' : 'text'}
              value={valueText}
              onChange={(event) => setValueText(event.target.value)}
            />
          )}
        </label>
        <div className="flex gap-2">
          <label className="flex-1 text-small text-[var(--color-text-tertiary)]">
            {t('v3.namespace.pages.graph.inspector.validFrom')}
            <Input
              className="mt-1"
              type="datetime-local"
              value={validFrom}
              onChange={(event) => setValidFrom(event.target.value)}
            />
          </label>
          <label className="flex-1 text-small text-[var(--color-text-tertiary)]">
            {t('v3.namespace.pages.graph.inspector.validTo')}
            <Input
              className="mt-1"
              type="datetime-local"
              value={validTo}
              onChange={(event) => setValidTo(event.target.value)}
            />
          </label>
        </div>
        <p className="text-small text-[var(--color-text-tertiary)]">{t(`${K}.utcHint`)}</p>
        <ReasonInput value={reason} onChange={setReason} />
      </div>
    </Modal>
  )
}

export function EventEditModal(props: {
  namespaceId: string
  event: EventRevisionResponse | null
  /** Subject node class context from the inspector (task 2.6 ruling 6). */
  subjectClassName?: string
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const { event } = props
  const [version, setVersion] = useState(1)
  const [eventType, setEventType] = useState('')
  const [occurredAt, setOccurredAt] = useState('')
  const [propertiesText, setPropertiesText] = useState('{}')
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [stale, setStale] = useState(false)
  const [ruleErrors, setRuleErrors] = useState<RuleViolation[] | null>(null)

  const fill = useCallback((row: {
    version: number
    event_type: string
    occurred_at: string
    properties: Record<string, unknown>
  }) => {
    setVersion(row.version)
    setEventType(row.event_type)
    setOccurredAt(toDatetimeInput(row.occurred_at))
    setPropertiesText(JSON.stringify(row.properties, null, 2))
    setStale(false)
    setRuleErrors(null)
  }, [])

  useEffect(() => {
    if (event === null) return
    fill(event)
    setReason('')
  }, [event, fill])

  const reloadLatest = async () => {
    if (event === null) return
    const detail = await getEvent(props.namespaceId, event.public_id)
    fill(detail.event)
  }

  const submit = async () => {
    if (event === null) return
    let properties: Record<string, unknown>
    try {
      const parsed: unknown = propertiesText.trim() === '' ? {} : JSON.parse(propertiesText)
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error(t('v3.namespace.pages.graph.common.propertiesMustBeObject'))
      }
      properties = parsed as Record<string, unknown>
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
      await updateEvent(event.public_id, {
        namespace_id: props.namespaceId,
        version,
        event_type: eventType,
        occurred_at: fromDatetimeInput(occurredAt),
        properties,
        ...(reason.trim() === '' ? {} : { reason: reason.trim() }),
      })
      message.success(t(`${K}.eventUpdated`))
      await props.onSaved()
    } catch (error) {
      const violations = ruleViolationsOf(error)
      if (violations !== null) setRuleErrors(violations)
      else if (isVersionConflict(error)) setStale(true)
      else message.error(error instanceof Error ? error.message : t(`${K}.saveFailed`))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title={t(`${K}.editEventTitle`)}
      open={event !== null}
      onCancel={props.onClose}
      okText={t('v3.namespace.pages.graph.common.save')}
      confirmLoading={saving}
      okButtonProps={{ disabled: eventType.trim() === '' || occurredAt === '' }}
      onOk={() => void submit()}
      destroyOnHidden
    >
      <div className="mt-4 flex flex-col gap-3">
        {stale && <StaleAlert onReload={reloadLatest} />}
        {ruleErrors !== null && <RuleViolationAlert violations={ruleErrors} />}
        {props.subjectClassName !== undefined && props.subjectClassName !== '' && (
          <p className="text-small text-[var(--color-text-tertiary)]">
            {t(`${K}.subjectClass`)}: <Tag>{props.subjectClassName}</Tag>
          </p>
        )}
        <label className="text-small text-[var(--color-text-tertiary)]">
          {t(`${K}.eventType`)}
          <Input
            className="mt-1"
            maxLength={64}
            value={eventType}
            onChange={(event_) => setEventType(event_.target.value)}
          />
        </label>
        <label className="text-small text-[var(--color-text-tertiary)]">
          {t(`${K}.occurredAt`)}
          <Input
            className="mt-1"
            type="datetime-local"
            value={occurredAt}
            onChange={(event_) => setOccurredAt(event_.target.value)}
          />
        </label>
        <p className="text-small text-[var(--color-text-tertiary)]">{t(`${K}.utcHint`)}</p>
        <label className="text-small text-[var(--color-text-tertiary)]">
          {t('v3.namespace.pages.graph.inspector.propertiesJson')}
          <Input.TextArea
            className="mt-1"
            rows={4}
            value={propertiesText}
            onChange={(event_) => setPropertiesText(event_.target.value)}
          />
        </label>
        <ReasonInput value={reason} onChange={setReason} />
      </div>
    </Modal>
  )
}

/** Deprecation always records why; shared by facts and events. */
export function DeprecateModal(props: {
  kind: 'fact' | 'event'
  namespaceId: string
  target: { public_id: string; version: number } | null
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const { target, kind } = props
  const [reason, setReason] = useState('')
  const [version, setVersion] = useState(1)
  const [saving, setSaving] = useState(false)
  const [stale, setStale] = useState(false)

  useEffect(() => {
    if (target === null) return
    setReason('')
    setVersion(target.version)
    setStale(false)
  }, [target])

  const reloadLatest = async () => {
    if (target === null) return
    const latest =
      kind === 'fact'
        ? (await getFact(props.namespaceId, target.public_id)).fact
        : (await getEvent(props.namespaceId, target.public_id)).event
    setVersion(latest.version)
    setStale(false)
  }

  const submit = async () => {
    if (target === null || reason.trim() === '') return
    setSaving(true)
    try {
      const body = { namespace_id: props.namespaceId, reason: reason.trim(), version }
      if (kind === 'fact') await deprecateFact(target.public_id, body)
      else await deprecateEvent(target.public_id, body)
      message.success(t(kind === 'fact' ? `${K}.factDeprecated` : `${K}.eventDeprecated`))
      await props.onSaved()
    } catch (error) {
      if (isVersionConflict(error)) setStale(true)
      else message.error(error instanceof Error ? error.message : t(`${K}.saveFailed`))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title={t(kind === 'fact' ? `${K}.deprecateFactTitle` : `${K}.deprecateEventTitle`)}
      open={target !== null}
      onCancel={props.onClose}
      okText={t(`${K}.deprecate`)}
      okButtonProps={{ danger: true, disabled: reason.trim() === '' }}
      confirmLoading={saving}
      onOk={() => void submit()}
      destroyOnHidden
    >
      <div className="mt-4 flex flex-col gap-3">
        {stale && <StaleAlert onReload={reloadLatest} />}
        <p className="text-small text-[var(--color-text-tertiary)]">{t(`${K}.deprecateHint`)}</p>
        <ReasonInput value={reason} onChange={setReason} required />
      </div>
    </Modal>
  )
}

function ReasonInput(props: { value: string; onChange: (value: string) => void; required?: boolean }) {
  const { t } = useTranslation('pages')
  return (
    <label className="text-small text-[var(--color-text-tertiary)]">
      {t(`${K}.reason`)}
      {props.required === true ? ' *' : ''}
      <Input.TextArea
        className="mt-1"
        rows={2}
        maxLength={2000}
        placeholder={t(`${K}.reasonPlaceholder`)}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
      />
    </label>
  )
}

/** Full revision history of the node's facts/events, optionally at a cognition time. */
export function RevisionsPanel(props: { namespaceId: string; subjectId: string }) {
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [recordedAsOf, setRecordedAsOf] = useState('')
  const [facts, setFacts] = useState<FactRevisionResponse[]>([])
  const [events, setEvents] = useState<EventRevisionResponse[]>([])
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const recorded = recordedAsOf === '' ? undefined : new Date(`${recordedAsOf}T23:59:59.999Z`).toISOString()
      const [factPage, eventPage] = await Promise.all([
        listFactRevisions(props.namespaceId, {
          subjectId: props.subjectId,
          includeDeprecated: true,
          recordedAsOf: recorded,
        }),
        listEventRevisions(props.namespaceId, {
          subjectId: props.subjectId,
          includeDeprecated: true,
          recordedAsOf: recorded,
        }),
      ])
      setFacts(factPage.items)
      setEvents(eventPage.items)
    } catch (error) {
      message.error(error instanceof Error ? error.message : t(`${K}.loadFailed`))
    } finally {
      setLoading(false)
    }
  }, [props.namespaceId, props.subjectId, recordedAsOf, message, t])

  useEffect(() => {
    void load()
  }, [load])

  const revisionColumns = [
    { title: t('v3.namespace.pages.graph.common.version'), dataIndex: 'version', width: 70 },
    {
      title: t(`${K}.changeKindLabel`),
      dataIndex: 'change_kind',
      render: (value: FactRevisionResponse['change_kind']) => changeKindLabel(value, t),
    },
    { title: t(`${K}.changedBy`), dataIndex: 'changed_by', render: (value: string | null) => value ?? '-' },
    { title: t(`${K}.reason`), dataIndex: 'reason', render: (value: string) => (value === '' ? '-' : value) },
    {
      title: t(`${K}.recordedAt`),
      dataIndex: 'recorded_at',
      render: (value: string) => new Date(value).toLocaleString(),
    },
    {
      title: t(`${K}.supersededAt`),
      dataIndex: 'superseded_at',
      render: (value: string | null) =>
        value === null ? <Tag color="green">{t(`${K}.current`)}</Tag> : new Date(value).toLocaleString(),
    },
  ]

  return (
    <div className="flex flex-col gap-3">
      <Space wrap>
        <label className="text-small text-[var(--color-text-tertiary)]">
          {t(`${K}.recordedAsOf`)}
          <Input
            className="mt-1"
            type="date"
            value={recordedAsOf}
            onChange={(event) => setRecordedAsOf(event.target.value)}
          />
        </label>
      </Space>
      <Typography.Text strong>{t(`${K}.factRevisions`)}</Typography.Text>
      <Table
        rowKey={(row: FactRevisionResponse) => `${row.public_id}-${row.version}`}
        size="small"
        loading={loading}
        dataSource={facts}
        pagination={false}
        columns={[
          ...revisionColumns.slice(0, 2),
          {
            title: t(`${K}.value`),
            render: (_: unknown, row: FactRevisionResponse) =>
              `${row.predicate} = ${formatFactValue(row.value)}`,
          },
          ...revisionColumns.slice(2),
        ]}
        locale={{ emptyText: <Empty description={t(`${K}.noFacts`)} /> }}
      />
      <Typography.Text strong>{t(`${K}.eventRevisions`)}</Typography.Text>
      <Table
        rowKey={(row: EventRevisionResponse) => `${row.public_id}-${row.version}`}
        size="small"
        loading={loading}
        dataSource={events}
        pagination={false}
        columns={[
          ...revisionColumns.slice(0, 2),
          {
            title: t(`${K}.eventType`),
            render: (_: unknown, row: EventRevisionResponse) => row.event_type,
          },
          ...revisionColumns.slice(2),
        ]}
        locale={{ emptyText: <Empty description={t(`${K}.noEvents`)} /> }}
      />
    </div>
  )
}

/** Timeline of one node; relations are current-only (design §6.5 limitation). */
export function TimelinePanel(props: { graphId: string; nodeId: string }) {
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [asOf, setAsOf] = useState('')
  const [recordedAsOf, setRecordedAsOf] = useState('')
  const [timeline, setTimeline] = useState<NodeTimelineResponse | null>(null)
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setTimeline(
        await getNodeTimeline(props.graphId, props.nodeId, {
          asOf: asOf === '' ? undefined : new Date(`${asOf}T23:59:59.999Z`).toISOString(),
          recordedAsOf:
            recordedAsOf === '' ? undefined : new Date(`${recordedAsOf}T23:59:59.999Z`).toISOString(),
        }),
      )
    } catch (error) {
      message.error(error instanceof Error ? error.message : t(`${K}.loadFailed`))
    } finally {
      setLoading(false)
    }
  }, [props.graphId, props.nodeId, asOf, recordedAsOf, message, t])

  useEffect(() => {
    void load()
  }, [load])

  const entries = [
    ...(timeline?.facts ?? []).map((fact) => ({
      key: `fact-${fact.public_id}-${fact.version}`,
      time: fact.valid_from,
      label: `${fact.predicate} = ${formatFactValue(fact.value)}`,
      kind: t(`${K}.fact`),
    })),
    ...(timeline?.events ?? []).map((event) => ({
      key: `event-${event.public_id}-${event.version}`,
      time: event.occurred_at,
      label: event.event_type,
      kind: t(`${K}.event`),
    })),
  ].sort((a, b) => a.time.localeCompare(b.time))

  return (
    <div className="flex flex-col gap-3">
      <Space wrap>
        <label className="text-small text-[var(--color-text-tertiary)]">
          {t(`${K}.asOf`)}
          <Input
            className="mt-1"
            type="date"
            value={asOf}
            onChange={(event) => setAsOf(event.target.value)}
          />
        </label>
        <label className="text-small text-[var(--color-text-tertiary)]">
          {t(`${K}.recordedAsOf`)}
          <Input
            className="mt-1"
            type="date"
            value={recordedAsOf}
            onChange={(event) => setRecordedAsOf(event.target.value)}
          />
        </label>
      </Space>
      {loading ? (
        <Typography.Text type="secondary">{t(`${K}.loading`)}</Typography.Text>
      ) : entries.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t(`${K}.emptyTimeline`)} />
      ) : (
        <ul className="flex flex-col gap-1 text-small">
          {entries.map((entry) => (
            <li key={entry.key} className="rounded bg-[var(--color-bg-page)] p-2">
              <Tag>{entry.kind}</Tag>
              {entry.label}
              <span className="ml-2 text-[var(--color-text-tertiary)]">
                {new Date(entry.time).toLocaleString()}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div>
        <Typography.Text strong>{t('v3.namespace.pages.graph.inspector.relations')}</Typography.Text>
        <p className="text-small text-[var(--color-text-tertiary)]">{t(`${K}.timelineRelationsNote`)}</p>
        <ul className="flex flex-col gap-1 text-small">
          {(timeline?.outgoing ?? []).map((relation) => (
            <li key={relation.public_id}>
              {relation.type} → {relation.object}
            </li>
          ))}
          {(timeline?.incoming ?? []).map((relation) => (
            <li key={relation.public_id}>
              {relation.subject} → {relation.type}
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
