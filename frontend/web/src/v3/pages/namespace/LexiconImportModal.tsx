import { useState, type ReactNode } from 'react'
import { Alert, App, Button, Form, Input, Modal, Space, Table, Tag, Typography, Upload } from 'antd'
import type { TableProps } from 'antd'
import type { LexiconImportPreviewItem } from '@corekg/contracts'
import { useTranslation } from 'react-i18next'
import { space } from '../../design/tokens'
import {
  bulkCreateLexicon,
  previewLexiconImport,
  previewLexiconImportFile,
} from '@/api/v3/domains/lexicon'

type PreviewRow = LexiconImportPreviewItem & { key: number }

function reasonOf(caught: unknown, fallback: string): string {
  return caught instanceof Error && caught.message !== '' ? caught.message : fallback
}

const statusColor: Record<LexiconImportPreviewItem['status'], string> = {
  ready: 'green',
  duplicate: 'orange',
  invalid: 'red',
}

export function LexiconImportModal(props: {
  namespaceId: string
  onClose: () => void
  onImported: () => void
}): ReactNode {
  const { namespaceId, onClose, onImported } = props
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [text, setText] = useState('')
  const [rows, setRows] = useState<PreviewRow[]>([])
  const [hasPreview, setHasPreview] = useState(false)
  const [selectedKeys, setSelectedKeys] = useState<number[]>([])
  const [extracting, setExtracting] = useState(false)
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const applyPreview = (items: LexiconImportPreviewItem[]) => {
    const nextRows = items.map((item, index) => ({ ...item, key: index }))
    setRows(nextRows)
    setHasPreview(true)
    setSelectedKeys(nextRows.filter((row) => row.status === 'ready').map((row) => row.key))
  }

  const extractText = async () => {
    setExtracting(true)
    setError(null)
    try {
      const res = await previewLexiconImport({ namespace_id: namespaceId, text })
      applyPreview(res.items)
    } catch (caught) {
      setError(
        t('v3.namespace.pages.lexicon.importFailed', { reason: reasonOf(caught, '') }),
      )
    } finally {
      setExtracting(false)
    }
  }

  const extractFile = async (file: File) => {
    setExtracting(true)
    setError(null)
    try {
      const res = await previewLexiconImportFile(namespaceId, file)
      applyPreview(res.items)
    } catch (caught) {
      setError(
        t('v3.namespace.pages.lexicon.importFailed', { reason: reasonOf(caught, '') }),
      )
    } finally {
      setExtracting(false)
    }
  }

  const confirm = async () => {
    const items = rows
      .filter((row) => row.status === 'ready' && selectedKeys.includes(row.key))
      .map((row) => ({ word: row.word, child_words: row.child_words }))
    if (items.length === 0) return
    setImporting(true)
    setError(null)
    try {
      const res = await bulkCreateLexicon('synonyms', { namespace_id: namespaceId, items })
      message.success(t('v3.namespace.pages.lexicon.imported', { count: res.created }))
      onImported()
      onClose()
    } catch (caught) {
      setError(
        t('v3.namespace.pages.lexicon.importSaveFailed', { reason: reasonOf(caught, '') }),
      )
    } finally {
      setImporting(false)
    }
  }

  const statusText: Record<LexiconImportPreviewItem['status'], string> = {
    ready: t('v3.namespace.pages.lexicon.importStatusReady'),
    duplicate: t('v3.namespace.pages.lexicon.importStatusDuplicate'),
    invalid: t('v3.namespace.pages.lexicon.importStatusInvalid'),
  }

  const columns: TableProps<PreviewRow>['columns'] = [
    { title: t('v3.namespace.pages.lexicon.columnWord'), dataIndex: 'word', key: 'word' },
    {
      title: t('v3.namespace.pages.lexicon.columnChildren'),
      key: 'child_words',
      render: (_: unknown, row: PreviewRow) => row.child_words.join('、'),
    },
    {
      key: 'status',
      render: (_: unknown, row: PreviewRow) => (
        <Space size={space.xs}>
          <Tag color={statusColor[row.status]}>{statusText[row.status]}</Tag>
          {row.reason !== undefined && (
            <Typography.Text type="secondary">{row.reason}</Typography.Text>
          )}
        </Space>
      ),
    },
  ]

  return (
    <Modal
      open
      title={t('v3.namespace.pages.lexicon.importTitle')}
      onCancel={onClose}
      footer={
        <Space>
          <Button onClick={onClose}>{t('v3.namespace.pages.lexicon.cancel')}</Button>
          {hasPreview && rows.length > 0 && (
            <Button
              type="primary"
              loading={importing}
              disabled={selectedKeys.length === 0}
              onClick={() => void confirm()}
            >
              {t('v3.namespace.pages.lexicon.importConfirm', {
                count: selectedKeys.length,
              })}
            </Button>
          )}
        </Space>
      }
    >
      {error !== null && (
        <Alert
          type="error"
          showIcon
          message={error}
          style={{ marginBottom: space.md }}
        />
      )}
      <Typography.Paragraph type="secondary">
        {t('v3.namespace.pages.lexicon.importHint')}
      </Typography.Paragraph>
      <Form layout="vertical">
        <Form.Item>
          <Input.TextArea
            aria-label={t('v3.namespace.pages.lexicon.importTextPlaceholder')}
            placeholder={t('v3.namespace.pages.lexicon.importTextPlaceholder')}
            rows={5}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </Form.Item>
        <Form.Item>
          <Space>
            <Button type="primary" loading={extracting} onClick={() => void extractText()}>
              {extracting
                ? t('v3.namespace.pages.lexicon.importExtracting')
                : t('v3.namespace.pages.lexicon.importExtract')}
            </Button>
            <Upload
              accept=".txt,.csv,.xlsx"
              maxCount={1}
              showUploadList={false}
              beforeUpload={(file) => {
                void extractFile(file)
                return false
              }}
            >
              <Button>{t('v3.namespace.pages.lexicon.importButton')}</Button>
            </Upload>
          </Space>
        </Form.Item>
      </Form>
      {hasPreview && rows.length === 0 && (
        <Alert
          type="info"
          showIcon
          message={t('v3.namespace.pages.lexicon.importEmpty')}
        />
      )}
      {hasPreview && rows.length > 0 && (
        <div>
          <Typography.Title level={5}>
            {t('v3.namespace.pages.lexicon.importPreviewTitle')}
          </Typography.Title>
          <Table<PreviewRow>
            size="small"
            rowKey="key"
            columns={columns}
            dataSource={rows}
            pagination={false}
            rowSelection={{
              selectedRowKeys: selectedKeys,
              onChange: (keys) => setSelectedKeys(keys.map(Number)),
              getCheckboxProps: (row) => ({ disabled: row.status !== 'ready' }),
            }}
          />
        </div>
      )}
    </Modal>
  )
}
