import { useCallback, useEffect, useState } from 'react'
import { Alert, App, Input, Modal, Select, Space, Tag, Typography } from 'antd'
import { useTranslation } from 'react-i18next'
import type {
  CandidateDetailDto,
  CandidateValidationError,
  FactValueDto,
} from '@corekg/contracts'
import { editCandidate } from '@/api/v3/domains/graph'
import { HttpError } from '@/api/v3/client'
import { fromDatetimeInput, toDatetimeInput } from './NodeKnowledge'

const K = 'v3.namespace.pages.graph.review'

function parseProperties(raw: string): Record<string, unknown> | null {
  if (raw.trim() === '') return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
  return parsed as Record<string, unknown>
}

/**
 * Candidate payload editor for all four target types (task 2.6 ruling 7).
 * Preserves the original `evidence_spans`; resolved internal ids are kept only
 * while their text reference is unchanged (a changed text drops the stale id so
 * the backend re-resolves from text instead of reverting the edit). 422
 * validation errors render per-item in the modal; a 409 version conflict prompts
 * and reloads the detail.
 */
export function ReviewCandidateModal(props: {
  candidate: CandidateDetailDto | null
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const { candidate } = props
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [classText, setClassText] = useState('')
  const [nameText, setNameText] = useState('')
  const [typeText, setTypeText] = useState('')
  const [subjectName, setSubjectName] = useState('')
  const [objectName, setObjectName] = useState('')
  const [predicate, setPredicate] = useState('')
  const [valueType, setValueType] = useState<FactValueDto['type']>('string')
  const [valueText, setValueText] = useState('')
  const [validFrom, setValidFrom] = useState('')
  const [validTo, setValidTo] = useState('')
  const [eventType, setEventType] = useState('')
  const [occurredAt, setOccurredAt] = useState('')
  const [propertiesText, setPropertiesText] = useState('{}')
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [errors, setErrors] = useState<CandidateValidationError[] | null>(null)

  const fill = useCallback((row: CandidateDetailDto) => {
    const payload = row.payload as Record<string, unknown>
    setClassText(String(payload.class ?? ''))
    setNameText(String(payload.name ?? ''))
    setTypeText(String(payload.type ?? ''))
    setSubjectName(String(payload.subject_name ?? ''))
    setObjectName(String(payload.object_name ?? ''))
    setPredicate(String(payload.predicate ?? ''))
    const value = payload.value as FactValueDto | undefined
    setValueType(value?.type ?? 'string')
    setValueText(
      value === undefined
        ? ''
        : value.type === 'time'
          ? toDatetimeInput(String(value.value))
          : String(value.value),
    )
    setValidFrom(typeof payload.valid_from === 'string' ? toDatetimeInput(payload.valid_from) : '')
    setValidTo(typeof payload.valid_to === 'string' ? toDatetimeInput(payload.valid_to) : '')
    setEventType(String(payload.event_type ?? ''))
    setOccurredAt(typeof payload.occurred_at === 'string' ? toDatetimeInput(payload.occurred_at) : '')
    const properties = payload.properties
    setPropertiesText(
      properties === undefined || properties === null
        ? '{}'
        : JSON.stringify(properties, null, 2),
    )
    setReason('')
    setErrors(null)
  }, [])

  useEffect(() => {
    if (candidate !== null) fill(candidate)
  }, [candidate, fill])

  if (candidate === null) return null
  const targetType = candidate.target_type

  const buildPayload = (): Record<string, unknown> | null => {
    const original = candidate.payload as Record<string, unknown>
    const spans = original.evidence_spans
    const withSpans = (payload: Record<string, unknown>) =>
      spans === undefined ? payload : { ...payload, evidence_spans: spans }
    // When an edited text reference changes, drop the resolved id so the backend
    // re-resolves from text rather than silently reverting to the stale id (I1).
    const clearIdIfChanged = (
      payload: Record<string, unknown>,
      idKey: string,
      textKey: string,
      edited: string,
    ) => {
      if (edited !== String(original[textKey] ?? '')) delete payload[idKey]
    }

    if (targetType === 'entity') {
      if (classText.trim() === '' || nameText.trim() === '') return null
      const properties = parseProperties(propertiesText)
      if (properties === null) return null
      const merged = { ...original, class: classText.trim(), name: nameText.trim(), properties }
      clearIdIfChanged(merged, 'class_id', 'class', classText.trim())
      return withSpans(merged)
    }
    if (targetType === 'relation') {
      if (typeText.trim() === '' || subjectName.trim() === '' || objectName.trim() === '') return null
      const properties = parseProperties(propertiesText)
      if (properties === null) return null
      const merged = {
        ...original,
        type: typeText.trim(),
        subject_name: subjectName.trim(),
        object_name: objectName.trim(),
        properties,
      }
      clearIdIfChanged(merged, 'type_id', 'type', typeText.trim())
      clearIdIfChanged(merged, 'subject_tag_id', 'subject_name', subjectName.trim())
      clearIdIfChanged(merged, 'object_tag_id', 'object_name', objectName.trim())
      return withSpans(merged)
    }
    if (targetType === 'fact') {
      if (subjectName.trim() === '' || predicate.trim() === '') return null
      let value: FactValueDto
      if (valueType === 'number') {
        const parsed = Number(valueText)
        if (valueText.trim() === '' || Number.isNaN(parsed)) return null
        value = { type: 'number', value: parsed }
      } else if (valueType === 'time') {
        if (valueText === '') return null
        value = { type: 'time', value: fromDatetimeInput(valueText) }
      } else if (valueType === 'bool') {
        value = { type: 'bool', value: valueText === 'true' }
      } else {
        value = { type: 'string', value: valueText }
      }
      const merged = {
        ...original,
        subject_name: subjectName.trim(),
        predicate: predicate.trim(),
        value,
        ...(validFrom === '' ? {} : { valid_from: fromDatetimeInput(validFrom) }),
        valid_to: validTo === '' ? null : fromDatetimeInput(validTo),
      }
      clearIdIfChanged(merged, 'subject_tag_id', 'subject_name', subjectName.trim())
      return withSpans(merged)
    }
    // event
    if (subjectName.trim() === '' || eventType.trim() === '' || occurredAt === '') return null
    const properties = parseProperties(propertiesText)
    if (properties === null) return null
    const merged = {
      ...original,
      subject_name: subjectName.trim(),
      event_type: eventType.trim(),
      occurred_at: fromDatetimeInput(occurredAt),
      properties,
    }
    clearIdIfChanged(merged, 'subject_tag_id', 'subject_name', subjectName.trim())
    return withSpans(merged)
  }

  const submit = async () => {
    const payload = buildPayload()
    if (payload === null) {
      message.error(t(`${K}.editInvalid`))
      return
    }
    setSaving(true)
    try {
      await editCandidate(candidate.public_id, {
        payload,
        version: candidate.version,
        ...(reason.trim() === '' ? {} : { reason: reason.trim() }),
      })
      message.success(t(`${K}.editSaved`))
      await props.onSaved()
      props.onClose()
    } catch (error) {
      if (error instanceof HttpError && error.status === 422) {
        const details = error.details as { errors?: CandidateValidationError[] } | undefined
        setErrors(details?.errors ?? [])
      } else if (error instanceof HttpError && error.code === 'candidate_version_conflict') {
        message.warning(t(`${K}.editVersionConflict`))
        await props.onSaved()
      } else {
        message.error(error instanceof Error ? error.message : t(`${K}.editFailed`))
      }
    } finally {
      setSaving(false)
    }
  }

  const label = (text: string) => (
    <span className="text-small text-[var(--color-text-tertiary)]">{text}</span>
  )

  return (
    <Modal
      title={t(`${K}.editCandidateTitle`)}
      open={candidate !== null}
      onCancel={props.onClose}
      onOk={() => void submit()}
      okText={t('v3.namespace.pages.graph.common.save')}
      cancelText={t('v3.namespace.pages.graph.common.cancel')}
      confirmLoading={saving}
      destroyOnClose
      width={560}
    >
      <div className="mt-2 flex flex-col gap-3">
        <Space>
          <Tag>{t(`${K}.${targetType}`)}</Tag>
          <span className="text-small text-[var(--color-text-tertiary)]">
            {t('v3.namespace.pages.graph.common.version', { version: candidate.version })}
          </span>
        </Space>
        {errors !== null && (
          <Alert
            type="error"
            showIcon
            message={t(`${K}.validationErrorsTitle`)}
            description={
              errors.length === 0 ? (
                t(`${K}.editFailed`)
              ) : (
                <ul className="flex flex-col gap-1">
                  {errors.map((item, index) => (
                    <li key={index}>
                      <Tag color="red">{item.code}</Tag>
                      {item.field !== undefined && item.field !== '' ? `${item.field}: ` : ''}
                      {item.message ?? ''}
                      {item.rule_kind !== undefined ? ` (${item.rule_kind})` : ''}
                    </li>
                  ))}
                </ul>
              )
            }
          />
        )}

        {targetType === 'entity' && (
          <>
            <label className="flex flex-col gap-1">
              {label(t(`${K}.class`))}
              <Input value={classText} onChange={(e) => setClassText(e.target.value)} aria-label={t(`${K}.class`)} />
            </label>
            <label className="flex flex-col gap-1">
              {label(t('v3.namespace.pages.graph.common.name'))}
              <Input value={nameText} onChange={(e) => setNameText(e.target.value)} aria-label={t('v3.namespace.pages.graph.common.name')} />
            </label>
          </>
        )}

        {targetType === 'relation' && (
          <>
            <label className="flex flex-col gap-1">
              {label(t('v3.namespace.pages.graph.common.relationType'))}
              <Input value={typeText} onChange={(e) => setTypeText(e.target.value)} aria-label={t('v3.namespace.pages.graph.common.relationType')} />
            </label>
            <label className="flex flex-col gap-1">
              {label(t(`${K}.subjectName`))}
              <Input value={subjectName} onChange={(e) => setSubjectName(e.target.value)} aria-label={t(`${K}.subjectName`)} />
            </label>
            <label className="flex flex-col gap-1">
              {label(t(`${K}.objectName`))}
              <Input value={objectName} onChange={(e) => setObjectName(e.target.value)} aria-label={t(`${K}.objectName`)} />
            </label>
          </>
        )}

        {targetType === 'fact' && (
          <>
            <label className="flex flex-col gap-1">
              {label(t(`${K}.subjectName`))}
              <Input value={subjectName} onChange={(e) => setSubjectName(e.target.value)} aria-label={t(`${K}.subjectName`)} />
            </label>
            <label className="flex flex-col gap-1">
              {label(t(`${K}.predicate`))}
              <Input value={predicate} onChange={(e) => setPredicate(e.target.value)} aria-label={t(`${K}.predicate`)} />
            </label>
            <label className="flex flex-col gap-1">
              {label(t(`${K}.valueType`))}
              <Select
                value={valueType}
                onChange={(next) => {
                  setValueType(next)
                  setValueText(next === 'bool' ? 'true' : '')
                }}
                options={(['string', 'number', 'time', 'bool'] as const).map((item) => ({
                  value: item,
                  label: t(`v3.namespace.pages.graph.knowledge.type.${item}`),
                }))}
              />
            </label>
            <label className="flex flex-col gap-1">
              {label(t(`${K}.value`))}
              {valueType === 'bool' ? (
                <Select
                  value={valueText === 'true' ? 'true' : 'false'}
                  onChange={setValueText}
                  options={[
                    { value: 'true', label: 'true' },
                    { value: 'false', label: 'false' },
                  ]}
                />
              ) : (
                <Input
                  type={valueType === 'time' ? 'datetime-local' : valueType === 'number' ? 'number' : 'text'}
                  value={valueText}
                  onChange={(e) => setValueText(e.target.value)}
                  aria-label={t(`${K}.value`)}
                />
              )}
            </label>
            <div className="flex gap-2">
              <label className="flex flex-1 flex-col gap-1">
                {label(t(`${K}.validFrom`))}
                <Input type="datetime-local" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} aria-label={t(`${K}.validFrom`)} />
              </label>
              <label className="flex flex-1 flex-col gap-1">
                {label(t(`${K}.validTo`))}
                <Input type="datetime-local" value={validTo} onChange={(e) => setValidTo(e.target.value)} aria-label={t(`${K}.validTo`)} />
              </label>
            </div>
          </>
        )}

        {targetType === 'event' && (
          <>
            <label className="flex flex-col gap-1">
              {label(t(`${K}.subjectName`))}
              <Input value={subjectName} onChange={(e) => setSubjectName(e.target.value)} aria-label={t(`${K}.subjectName`)} />
            </label>
            <label className="flex flex-col gap-1">
              {label(t(`${K}.eventType`))}
              <Input value={eventType} onChange={(e) => setEventType(e.target.value)} aria-label={t(`${K}.eventType`)} />
            </label>
            <label className="flex flex-col gap-1">
              {label(t(`${K}.occurredAt`))}
              <Input type="datetime-local" value={occurredAt} onChange={(e) => setOccurredAt(e.target.value)} aria-label={t(`${K}.occurredAt`)} />
            </label>
          </>
        )}

        {targetType !== 'fact' && (
          <label className="flex flex-col gap-1">
            {label(t(`${K}.propertiesJson`))}
            <Input.TextArea
              rows={4}
              value={propertiesText}
              onChange={(e) => setPropertiesText(e.target.value)}
              aria-label={t(`${K}.propertiesJson`)}
            />
          </label>
        )}

        <label className="flex flex-col gap-1">
          {label(t(`${K}.reason`))}
          <Input
            maxLength={1000}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={t(`${K}.reasonPlaceholder`)}
            aria-label={t(`${K}.reason`)}
          />
        </label>
        <Typography.Text type="secondary" className="text-small">
          {t(`${K}.editEvidenceHint`)}
        </Typography.Text>
      </div>
    </Modal>
  )
}
