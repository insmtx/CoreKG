import { useCallback, useEffect, useState } from 'react'
import { Alert, App, Button, Descriptions, Empty, Input, Modal, Select, Space, Table, Tag, Typography } from 'antd'
import { useTranslation } from 'react-i18next'
import type {
  CandidateTargetTypeDto,
  CandidateValidationError,
  PublishRecordActionDto,
  PublishRecordDetailDto,
  PublishRecordDto,
} from '@corekg/contracts'
import {
  getPublishRecord,
  listPublishRecords,
  restorePublishRecord,
} from '@/api/v3/domains/graph'
import { HttpError } from '@/api/v3/client'

const K = 'v3.namespace.pages.graph.review'
const TARGET_TYPES: CandidateTargetTypeDto[] = ['entity', 'relation', 'fact', 'event']
const ACTIONS: PublishRecordActionDto[] = ['publish', 'update', 'deprecate', 'delete', 'restore']

/**
 * Publish-record history with snapshot/diff detail and confirmed restore
 * (task 2.6 ruling 7). Restore creates a new version and never rewrites
 * history, so it always goes through an explicit confirmation with an optional
 * reason.
 */
export function PublishRecordsSection(props: {
  graphId: string
  onRestored: () => Promise<void> | void
}) {
  const { graphId } = props
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [records, setRecords] = useState<PublishRecordDto[]>([])
  const [loading, setLoading] = useState(true)
  const [targetType, setTargetType] = useState<CandidateTargetTypeDto | undefined>()
  const [targetPublicId, setTargetPublicId] = useState('')
  const [action, setAction] = useState<PublishRecordActionDto | undefined>()
  const [detail, setDetail] = useState<PublishRecordDetailDto | null>(null)
  const [restoreTarget, setRestoreTarget] = useState<PublishRecordDto | null>(null)
  const [restoreReason, setRestoreReason] = useState('')
  const [restoring, setRestoring] = useState(false)
  const [restoreErrors, setRestoreErrors] = useState<CandidateValidationError[] | null>(null)

  const loadRecords = useCallback(async () => {
    setLoading(true)
    try {
      const page = await listPublishRecords(graphId, {
        ...(targetType === undefined ? {} : { target_type: targetType }),
        ...(targetPublicId.trim() === '' ? {} : { target_public_id: targetPublicId.trim() }),
        ...(action === undefined ? {} : { action }),
        limit: 100,
      })
      setRecords(page.items)
    } catch (error) {
      message.error(
        error instanceof Error ? error.message : t(`${K}.loadRecordsFailed`),
      )
    } finally {
      setLoading(false)
    }
  }, [graphId, targetType, targetPublicId, action, message, t])

  useEffect(() => {
    void loadRecords()
  }, [loadRecords])

  const openDetail = async (record: PublishRecordDto) => {
    try {
      setDetail(await getPublishRecord(record.public_id))
    } catch (error) {
      message.error(
        error instanceof Error ? error.message : t(`${K}.loadRecordFailed`),
      )
    }
  }

  const confirmRestore = async () => {
    if (restoreTarget === null) return
    setRestoring(true)
    try {
      await restorePublishRecord(restoreTarget.public_id, {
        ...(restoreReason.trim() === '' ? {} : { reason: restoreReason.trim() }),
      })
      message.success(t(`${K}.restoreDone`))
      setRestoreTarget(null)
      setDetail(null)
      await loadRecords()
      await props.onRestored()
    } catch (error) {
      if (error instanceof HttpError && error.code === 'restore_validation_failed') {
        const details = error.details as { errors?: CandidateValidationError[] } | undefined
        setRestoreErrors(details?.errors ?? [])
      } else if (error instanceof HttpError && error.code === 'restore_conflict') {
        message.error(t(`${K}.restoreConflict`))
      } else if (error instanceof HttpError && error.code === 'snapshot_unavailable') {
        message.error(t(`${K}.snapshotUnavailable`))
      } else {
        message.error(error instanceof Error ? error.message : t(`${K}.restoreFailed`))
      }
    } finally {
      setRestoring(false)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <Space wrap>
        <Select
          allowClear
          placeholder={t(`${K}.typeAll`)}
          style={{ width: 130 }}
          value={targetType}
          onChange={setTargetType}
          options={TARGET_TYPES.map((item) => ({ value: item, label: t(`${K}.${item}`) }))}
        />
        <Input
          allowClear
          placeholder={t(`${K}.targetPublicId`)}
          style={{ width: 200 }}
          value={targetPublicId}
          onChange={(e) => setTargetPublicId(e.target.value)}
          aria-label={t(`${K}.targetPublicId`)}
        />
        <Select
          allowClear
          placeholder={t(`${K}.actionAll`)}
          style={{ width: 130 }}
          value={action}
          onChange={setAction}
          options={ACTIONS.map((item) => ({ value: item, label: t(`${K}.action.${item}`) }))}
        />
        <Button onClick={() => void loadRecords()}>{t(`${K}.refresh`)}</Button>
      </Space>
      <Table<PublishRecordDto>
        rowKey="public_id"
        size="small"
        loading={loading}
        dataSource={records}
        pagination={{ pageSize: 10, hideOnSinglePage: true }}
        locale={{ emptyText: <Empty description={t(`${K}.noRecords`)} /> }}
        columns={[
          {
            title: t('v3.namespace.pages.graph.common.type'),
            dataIndex: 'target_type',
            render: (value: CandidateTargetTypeDto) => t(`${K}.${value}`),
          },
          {
            title: t(`${K}.targetPublicId`),
            dataIndex: 'target_public_id',
            render: (value: string) => <code>{value}</code>,
          },
          { title: t(`${K}.versionLabel`), dataIndex: 'version', width: 64 },
          {
            title: t(`${K}.actionLabel`),
            dataIndex: 'action',
            render: (value: PublishRecordActionDto) => <Tag>{t(`${K}.action.${value}`)}</Tag>,
          },
          { title: t(`${K}.changedBy`), dataIndex: 'changed_by', render: (value: string | null) => value ?? '-' },
          { title: t(`${K}.createdAt`), dataIndex: 'created_at' },
          {
            title: t('v3.namespace.pages.graph.common.actions'),
            key: 'actions',
            width: 140,
            render: (_: unknown, row) => (
              <Space>
                <a onClick={() => void openDetail(row)}>{t(`${K}.recordDetail`)}</a>
                <a
                  onClick={() => {
                    setRestoreReason('')
                    setRestoreErrors(null)
                    setRestoreTarget(row)
                  }}
                >
                  {t(`${K}.restore`)}
                </a>
              </Space>
            ),
          },
        ]}
      />

      {detail !== null && (
        <div className="flex flex-col gap-2 rounded bg-[var(--color-bg-page)] p-3" data-record-detail={detail.public_id}>
          <Typography.Text strong>{t(`${K}.recordDetail`)}</Typography.Text>
          <Descriptions
            size="small"
            column={2}
            bordered
            items={[
              { key: 'action', label: t(`${K}.actionLabel`), children: t(`${K}.action.${detail.action}`) },
              { key: 'version', label: t(`${K}.versionLabel`), children: detail.version },
              { key: 'actor', label: t(`${K}.actorType`), children: detail.actor_type },
              { key: 'auto', label: t(`${K}.auto`), children: String(detail.auto) },
              { key: 'reason', label: t(`${K}.reason`), children: detail.reason === '' ? '-' : detail.reason },
              { key: 'restoredFrom', label: t(`${K}.restoredFrom`), children: detail.restored_from ?? '-' },
            ]}
          />
          <div className="flex gap-3">
            <div className="flex-1">
              <Typography.Text type="secondary">{t(`${K}.snapshotBefore`)}</Typography.Text>
              <pre className="mt-1 max-h-48 overflow-auto rounded bg-[var(--color-bg-surface)] p-2 text-small">
                {detail.snapshot_before === null ? '-' : JSON.stringify(detail.snapshot_before, null, 2)}
              </pre>
            </div>
            <div className="flex-1">
              <Typography.Text type="secondary">{t(`${K}.snapshotAfter`)}</Typography.Text>
              <pre className="mt-1 max-h-48 overflow-auto rounded bg-[var(--color-bg-surface)] p-2 text-small">
                {detail.snapshot_after === null ? '-' : JSON.stringify(detail.snapshot_after, null, 2)}
              </pre>
            </div>
          </div>
          {detail.diff.length > 0 && (
            <Table
              rowKey="field"
              size="small"
              dataSource={detail.diff}
              pagination={false}
              columns={[
                { title: t(`${K}.field`), dataIndex: 'field' },
                {
                  title: t(`${K}.before`),
                  dataIndex: 'before',
                  render: (value: unknown) => <code>{JSON.stringify(value)}</code>,
                },
                {
                  title: t(`${K}.after`),
                  dataIndex: 'after',
                  render: (value: unknown) => <code>{JSON.stringify(value)}</code>,
                },
              ]}
            />
          )}
        </div>
      )}

      <Modal
        title={t(`${K}.restoreTitle`)}
        open={restoreTarget !== null}
        onCancel={() => setRestoreTarget(null)}
        onOk={() => void confirmRestore()}
        okText={t(`${K}.restore`)}
        cancelText={t('v3.namespace.pages.graph.common.cancel')}
        confirmLoading={restoring}
        okButtonProps={{ danger: true }}
      >
        <p>{t(`${K}.restoreConfirm`)}</p>
        {restoreErrors !== null && (
          <Alert
            className="mb-2"
            type="error"
            showIcon
            message={t(`${K}.restoreValidationFailed`)}
            description={
              <ul className="flex flex-col gap-1">
                {restoreErrors.map((item, index) => (
                  <li key={index}>
                    <Tag color="red">{item.code}</Tag>
                    {item.field !== undefined && item.field !== '' ? `${item.field}: ` : ''}
                    {item.message ?? ''}
                  </li>
                ))}
              </ul>
            }
          />
        )}
        <div className="flex flex-col gap-1">
          <Typography.Text>{t(`${K}.restoreReasonLabel`)}</Typography.Text>
          <Input
            maxLength={2000}
            value={restoreReason}
            onChange={(e) => setRestoreReason(e.target.value)}
            aria-label={t(`${K}.restoreReasonLabel`)}
          />
        </div>
      </Modal>
    </div>
  )
}
