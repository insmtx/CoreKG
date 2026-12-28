import { useEffect, useState } from 'react'
import { Alert, Modal, Spin, Tag } from 'antd'
import { useTranslation } from 'react-i18next'
import type { GraphBulkAffected, GraphBulkRequest, GraphBulkResponse } from '@corekg/contracts'
import { previewBulk, runBulk, type GraphNode } from '@/api/v3/domains/graph'
import { HttpError } from '@/api/v3/client'

const K = 'v3.namespace.pages.graph.bulk'

function AffectedList(props: { affected: GraphBulkAffected[] }) {
  const { t } = useTranslation('pages')
  if (props.affected.length === 0) return null
  return (
    <ul className="mt-1 flex flex-col gap-1 text-small">
      {props.affected.map((item, index) => (
        <li key={index}>
          <Tag>{item.target_type}</Tag>
          {item.public_id}
          <span className="ml-2 text-[var(--color-text-tertiary)]">
            {t(`${K}.affected`)}: {item.reasons.join('；')}
          </span>
        </li>
      ))}
    </ul>
  )
}

/** Preview-then-execute bulk dialog (task 3.2 ruling 7); never enters the undo stack. */
export function BulkPreviewModal(props: {
  graphId: string
  request: GraphBulkRequest
  nodes: GraphNode[]
  open: boolean
  onClose: () => void
  onExecuted: () => Promise<void> | void
}) {
  const { t } = useTranslation('pages')
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof previewBulk>> | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<GraphBulkResponse | null>(null)
  const [runError, setRunError] = useState<string | null>(null)
  const [blockedFailed, setBlockedFailed] = useState<GraphBulkResponse['failed'] | null>(null)

  useEffect(() => {
    if (!props.open) return
    let cancelled = false
    setPreview(null)
    setPreviewError(null)
    setResult(null)
    setRunError(null)
    setBlockedFailed(null)
    previewBulk(props.graphId, props.request)
      .then((response) => {
        if (!cancelled) setPreview(response)
      })
      .catch((error: unknown) => {
        if (!cancelled)
          setPreviewError(
            error instanceof Error ? error.message : t(`${K}.previewFailed`),
          )
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.open, props.graphId, props.request])

  const nameOf = (publicId: string) =>
    props.nodes.find((node) => node.public_id === publicId)?.name ?? publicId
  const hasBlocked = preview !== null && preview.items.some((item) => !item.executable)
  // Only deprecate/delete default to all-or-nothing; update_* are partial by
  // default on the backend (ruling 7), so blockers never disable their confirm.
  const destructive = props.request.op === 'deprecate' || props.request.op === 'delete'
  const allOrNothingBlocked = hasBlocked && destructive && props.request.mode !== 'partial'

  const execute = async () => {
    setRunning(true)
    setRunError(null)
    setBlockedFailed(null)
    try {
      const response = await runBulk(props.graphId, props.request)
      setResult(response)
      await props.onExecuted()
    } catch (error) {
      if (error instanceof HttpError && error.code === 'bulk_blocked') {
        setRunError(t(`${K}.bulkBlocked`))
        setBlockedFailed(
          (error.details as { failed?: GraphBulkResponse['failed'] } | undefined)?.failed ?? [],
        )
      } else {
        setRunError(error instanceof Error ? error.message : t(`${K}.runFailed`))
      }
    } finally {
      setRunning(false)
    }
  }

  return (
    <Modal
      title={t(`${K}.previewTitle`)}
      open={props.open}
      onCancel={props.onClose}
      okText={t(`${K}.confirm`)}
      confirmLoading={running}
      okButtonProps={{
        disabled: preview === null || running || result !== null || allOrNothingBlocked,
        danger: props.request.op === 'delete' || props.request.op === 'deprecate',
      }}
      onOk={() => void execute()}
      width={640}
      destroyOnHidden
    >
      <div className="mt-4 flex flex-col gap-3">
        {preview === null && previewError === null && <Spin />}
        {previewError !== null && <Alert type="error" showIcon message={previewError} />}
        {preview !== null && (
          <ul className="flex flex-col gap-2">
            {preview.items.map((item) => (
              <li key={item.public_id} className="rounded bg-[var(--color-bg-page)] p-2 text-body">
                <Tag color={item.executable ? 'green' : 'red'}>
                  {item.executable ? t(`${K}.executable`) : t(`${K}.blocked`)}
                </Tag>
                {nameOf(item.public_id)}
                <span className="ml-2 text-small text-[var(--color-text-tertiary)]">
                  {item.public_id}
                </span>
                {item.code !== null && (
                  <div className="mt-1 text-small">
                    <Tag color="red">{item.code}</Tag>
                    {item.message}
                  </div>
                )}
                <AffectedList affected={item.affected} />
              </li>
            ))}
          </ul>
        )}
        {allOrNothingBlocked && (
          <Alert type="warning" showIcon message={t(`${K}.allOrNothingBlocked`)} />
        )}
        {runError !== null && <Alert type="error" showIcon message={runError} />}
        {blockedFailed !== null && blockedFailed.length > 0 && (
          <ul className="flex flex-col gap-2">
            {blockedFailed.map((item) => (
              <li key={item.public_id} className="rounded bg-[var(--color-bg-page)] p-2 text-body">
                <Tag color="red">{item.code}</Tag>
                {nameOf(item.public_id)}
                <span className="ml-2 text-small text-[var(--color-text-tertiary)]">
                  {item.public_id}
                </span>
                <div className="mt-1 text-small">{item.message}</div>
                <AffectedList affected={item.affected} />
              </li>
            ))}
          </ul>
        )}
        {result !== null && (
          <div className="flex flex-col gap-2">
            <p className="text-body">
              <Tag color="green">{t(`${K}.succeededCount`, { count: result.succeeded.length })}</Tag>
              <Tag color={result.failed.length > 0 ? 'red' : 'default'}>
                {t(`${K}.failedCount`, { count: result.failed.length })}
              </Tag>
            </p>
            {result.failed.length > 0 && (
              <ul className="flex flex-col gap-2">
                {result.failed.map((item) => (
                  <li key={item.public_id} className="rounded bg-[var(--color-bg-page)] p-2 text-body">
                    <Tag color="red">{item.code}</Tag>
                    {nameOf(item.public_id)}
                    <span className="ml-2 text-small text-[var(--color-text-tertiary)]">
                      {item.public_id}
                    </span>
                    <div className="mt-1 text-small">{item.message}</div>
                    <AffectedList affected={item.affected} />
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
