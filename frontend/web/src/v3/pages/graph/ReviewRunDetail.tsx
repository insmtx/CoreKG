import { useState } from 'react'
import { Alert, App, Button, Descriptions, Space, Table, Tag, Typography } from 'antd'
import { useTranslation } from 'react-i18next'
import type {
  ExtractionBlockSummaryDto,
  ExtractionRunResponse,
  ExtractionRunSnapshotDto,
} from '@corekg/contracts'
import { retryExtraction } from '@/api/v3/domains/graph'
import { statusLabel } from '../../status'

const K = 'v3.namespace.pages.graph.review'

/**
 * One extraction run's reproducible snapshot, output reference and block
 * progress (task 2.6 ruling 7). Retry is run-level only: block buttons call the
 * same `retryExtraction(runId)` endpoint, which re-runs failed/skipped blocks.
 */
export function ReviewRunDetail(props: {
  run: ExtractionRunResponse
  onRetried: () => Promise<void> | void
}) {
  const { run } = props
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [retrying, setRetrying] = useState(false)

  const retry = async () => {
    setRetrying(true)
    try {
      await retryExtraction(run.public_id)
      message.success(t(`${K}.runRetryDone`))
      await props.onRetried()
    } catch (error) {
      message.error(
        error instanceof Error ? error.message : t(`${K}.runRetryFailed`),
      )
    } finally {
      setRetrying(false)
    }
  }

  const snapshot = run.run_snapshot as Partial<ExtractionRunSnapshotDto>
  const hasSnapshot = Object.keys(run.run_snapshot).length > 0
  const canRetryRun = run.status === 'failed' || run.status === 'budget_exceeded'
  const parameters = snapshot.parameters

  return (
    <div className="flex flex-col gap-3" data-run-detail={run.public_id}>
      <Descriptions
        size="small"
        column={2}
        bordered
        items={[
          { key: 'doc', label: t(`${K}.documentTitle`), children: run.document_title },
          { key: 'docVersion', label: t(`${K}.documentVersion`), children: <code>{run.document_version_id}</code> },
          {
            key: 'status',
            label: t('v3.namespace.pages.graph.common.status'),
            children: <Tag>{statusLabel(run.status)}</Tag>,
          },
          { key: 'retryCount', label: t(`${K}.retryCount`), children: run.retry_count },
          { key: 'prompt', label: t(`${K}.promptVersion`), children: run.prompt_version },
          { key: 'profile', label: t(`${K}.modelProfile`), children: run.model_profile_id ?? '-' },
          { key: 'created', label: t(`${K}.createdAt`), children: run.created_at },
          { key: 'error', label: t(`${K}.error`), children: run.error === '' ? '-' : run.error },
        ]}
      />

      <div className="flex items-center">
        <Typography.Text strong>{t(`${K}.runSnapshot`)}</Typography.Text>
        {canRetryRun && (
          <Button
            size="small"
            className="ml-auto"
            loading={retrying}
            disabled={retrying}
            onClick={() => void retry()}
          >
            {t(`${K}.retryRun`)}
          </Button>
        )}
      </div>
      {!hasSnapshot ? (
        <Alert type="info" showIcon message={t(`${K}.legacySnapshot`)} />
      ) : (
        <Descriptions
          size="small"
          column={2}
          bordered
          items={[
            { key: 'docVersion', label: t(`${K}.documentVersion`), children: <code>{snapshot.document_version_id}</code> },
            { key: 'docHash', label: t(`${K}.docContentHash`), children: <code>{snapshot.document_content_hash}</code> },
            { key: 'passageHash', label: t(`${K}.passageSetHash`), children: <code>{snapshot.passage_set_hash}</code> },
            { key: 'eov', label: t(`${K}.eovId`), children: snapshot.effective_ontology_version_id ?? '-' },
            { key: 'eovHash', label: t(`${K}.eovContentHash`), children: <code>{snapshot.effective_ontology_content_hash ?? '-'}</code> },
            { key: 'profile', label: t(`${K}.modelProfile`), children: snapshot.model_profile_id ?? '-' },
            { key: 'model', label: t(`${K}.model`), children: snapshot.model },
            { key: 'modelVersion', label: t(`${K}.modelVersion`), children: snapshot.model_version },
            {
              key: 'provider',
              label: t(`${K}.provider`),
              children: `${snapshot.provider_name ?? ''} (${snapshot.provider_type ?? ''})`,
            },
            { key: 'prompt', label: t(`${K}.promptVersion`), children: snapshot.prompt_version },
            { key: 'templateHash', label: t(`${K}.promptTemplateHash`), children: <code>{snapshot.prompt_template_hash}</code> },
            { key: 'renderHash', label: t(`${K}.renderedPromptHash`), children: <code>{snapshot.rendered_prompt_hash}</code> },
            {
              key: 'params',
              label: t(`${K}.parameters`),
              span: 2,
              children: parameters === undefined ? '-' : (
                <span>
                  {t(`${K}.temperature`)}: {parameters.temperature} ·{' '}
                  {t(`${K}.maxTokens`)}: {parameters.max_tokens} ·{' '}
                  {t(`${K}.maxBatchTokens`)}: {parameters.max_batch_tokens} ·{' '}
                  {t(`${K}.maxInputChars`)}: {parameters.max_input_chars}
                </span>
              ),
            },
            { key: 'outputSchema', label: t(`${K}.outputSchemaVersion`), children: snapshot.output_schema_version },
            { key: 'pipeline', label: t(`${K}.pipelineVersion`), children: snapshot.pipeline_version },
          ]}
        />
      )}

      {run.output_snapshot_ref !== null && (
        <p className="text-small text-[var(--color-text-tertiary)]">
          {t(`${K}.outputSnapshotRef`)}: <code>{run.output_snapshot_ref.content_hash}</code>{' '}
          ({run.output_snapshot_ref.blocks.length} {t(`${K}.blocks`)})
        </p>
      )}

      <div className="flex items-center gap-2">
        <Typography.Text strong>{t(`${K}.blocks`)}</Typography.Text>
        <span className="text-small text-[var(--color-text-tertiary)]">
          {t(`${K}.blockProgress`, {
            done: run.block_done,
            total: run.block_total,
            failed: run.failed_blocks.length,
          })}
        </span>
        {run.failures.length > 0 && (
          <Tag color="red">{t(`${K}.failures`)}: {run.failures.length}</Tag>
        )}
      </div>
      <Table<ExtractionBlockSummaryDto>
        rowKey="block_index"
        size="small"
        dataSource={run.blocks}
        pagination={false}
        columns={[
          { title: t(`${K}.blockIndex`), dataIndex: 'block_index', width: 64 },
          { title: t(`${K}.passageCount`), dataIndex: 'passage_count', width: 80 },
          {
            title: t('v3.namespace.pages.graph.common.status'),
            dataIndex: 'status',
            render: (value: ExtractionBlockSummaryDto['status']) => (
              <Tag
                color={
                  value === 'succeeded' ? 'green'
                    : value === 'failed' ? 'red'
                      : value === 'skipped_budget' ? 'orange'
                        : value === 'running' ? 'blue'
                          : 'default'
                }
              >
                {statusLabel(value)}
              </Tag>
            ),
          },
          { title: t(`${K}.attempt`), dataIndex: 'attempt', width: 64 },
          { title: t(`${K}.error`), dataIndex: 'error', render: (value: string) => value === '' ? '-' : value },
          {
            title: t(`${K}.outputContentHash`),
            dataIndex: 'output_content_hash',
            render: (value: string | null) => (value === null ? '-' : <code>{value.slice(0, 12)}…</code>),
          },
          {
            title: t('v3.namespace.pages.graph.common.actions'),
            key: 'actions',
            width: 90,
            render: (_: unknown, row) =>
              row.status === 'failed' || row.status === 'skipped_budget' ? (
                <Button
                  size="small"
                  loading={retrying}
                  disabled={retrying}
                  onClick={() => void retry()}
                >
                  {t(`${K}.retryBlock`)}
                </Button>
              ) : null,
          },
        ]}
      />
      <Space>
        <Button size="small" onClick={() => void props.onRetried()}>
          {t(`${K}.refresh`)}
        </Button>
      </Space>
    </div>
  )
}
