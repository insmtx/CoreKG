import { useRef, useState, type ReactNode } from 'react'
import { Alert, App, Button, Form, Input, Modal, Space, Table, Tag, Typography, Upload } from 'antd'
import type { TableProps } from 'antd'
import { useTranslation } from 'react-i18next'
import { space } from '../design/tokens'

type ImportStatus = 'ready' | 'duplicate' | 'invalid'

type InternalRow<T> = { key: number; item: T }

const statusColor: Record<ImportStatus, string> = {
  ready: 'green',
  duplicate: 'orange',
  invalid: 'red',
}

function reasonOf(caught: unknown, fallback: string): string {
  return caught instanceof Error && caught.message !== '' ? caught.message : fallback
}

export function SmartImportModal<
  T extends { status: ImportStatus; reason?: string },
  R extends { created: number } = { created: number },
>(props: {
  title: string
  hint: string
  placeholder: string
  columns: Array<{ title: string; render: (row: T) => ReactNode }>
  reasonText: (reason: string) => string
  previewText: (text: string) => Promise<{ items: T[] }>
  previewFile: (file: File) => Promise<{ items: T[] }>
  bulkCreate: (items: T[]) => Promise<R>
  successMessage: (count: number) => string
  onClose: () => void
  onImported: (result: R) => void | Promise<void>
}): ReactNode {
  const {
    title,
    hint,
    placeholder,
    columns,
    reasonText,
    previewText,
    previewFile,
    bulkCreate,
    successMessage,
    onClose,
    onImported,
  } = props
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [text, setText] = useState('')
  const [rows, setRows] = useState<Array<InternalRow<T>>>([])
  const [hasPreview, setHasPreview] = useState(false)
  const [selectedKeys, setSelectedKeys] = useState<number[]>([])
  const [extracting, setExtracting] = useState(false)
  const [importing, setImporting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestId = useRef(0)

  const applyPreview = (items: T[]) => {
    const nextRows = items.map((item, index) => ({ key: index, item }))
    setRows(nextRows)
    setHasPreview(true)
    setSelectedKeys(
      nextRows.filter((row) => row.item.status === 'ready').map((row) => row.key),
    )
  }

  const startExtraction = (): number => {
    const id = requestId.current + 1
    requestId.current = id
    setExtracting(true)
    setError(null)
    setRows([])
    setHasPreview(false)
    setSelectedKeys([])
    return id
  }

  const failExtraction = (id: number, caught: unknown) => {
    if (id !== requestId.current) return
    setError(
      t('v3.namespace.pages.smartImport.failed', { reason: reasonOf(caught, '') }),
    )
  }

  const extractText = async () => {
    const id = startExtraction()
    try {
      const res = await previewText(text)
      if (id === requestId.current) applyPreview(res.items)
    } catch (caught) {
      failExtraction(id, caught)
    } finally {
      if (id === requestId.current) setExtracting(false)
    }
  }

  const extractFile = async (file: File) => {
    const id = startExtraction()
    try {
      const res = await previewFile(file)
      if (id === requestId.current) applyPreview(res.items)
    } catch (caught) {
      failExtraction(id, caught)
    } finally {
      if (id === requestId.current) setExtracting(false)
    }
  }

  const confirm = async () => {
    const items = rows
      .filter((row) => row.item.status === 'ready' && selectedKeys.includes(row.key))
      .map((row) => row.item)
    if (items.length === 0) return
    setImporting(true)
    setError(null)
    let res: R
    try {
      res = await bulkCreate(items)
    } catch (caught) {
      setError(
        t('v3.namespace.pages.smartImport.saveFailed', { reason: reasonOf(caught, '') }),
      )
      setImporting(false)
      return
    }
    setImporting(false)
    message.success(successMessage(res.created))
    try {
      await onImported(res)
    } catch {
      // parent refresh errors do not undo a completed import
    } finally {
      onClose()
    }
  }

  const statusText: Record<ImportStatus, string> = {
    ready: t('v3.namespace.pages.smartImport.statusReady'),
    duplicate: t('v3.namespace.pages.smartImport.statusDuplicate'),
    invalid: t('v3.namespace.pages.smartImport.statusInvalid'),
  }

  const tableColumns: TableProps<InternalRow<T>>['columns'] = [
    ...columns.map((column, index) => ({
      title: column.title,
      key: `column-${index}`,
      render: (_: unknown, row: InternalRow<T>) => column.render(row.item),
    })),
    {
      title: t('v3.namespace.pages.smartImport.status'),
      key: 'status',
      render: (_: unknown, row: InternalRow<T>) => (
        <Space size={space.xs}>
          <Tag color={statusColor[row.item.status]}>{statusText[row.item.status]}</Tag>
          {row.item.reason !== undefined && (
            <Typography.Text type="secondary">{reasonText(row.item.reason)}</Typography.Text>
          )}
        </Space>
      ),
    },
  ]

  return (
    <Modal
      open
      title={title}
      onCancel={onClose}
      footer={
        <Space>
          <Button onClick={onClose}>{t('v3.namespace.pages.smartImport.cancel')}</Button>
          {hasPreview && rows.length > 0 && (
            <Button
              type="primary"
              loading={importing}
              disabled={selectedKeys.length === 0}
              onClick={() => void confirm()}
            >
              {t('v3.namespace.pages.smartImport.confirm', {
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
      <Typography.Paragraph type="secondary">{hint}</Typography.Paragraph>
      <Form layout="vertical">
        <Form.Item>
          <Input.TextArea
            aria-label={placeholder}
            placeholder={placeholder}
            rows={5}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </Form.Item>
        <Form.Item>
          <Space>
            <Button
              type="primary"
              loading={extracting}
              disabled={extracting}
              onClick={() => void extractText()}
            >
              {extracting
                ? t('v3.namespace.pages.smartImport.extracting')
                : t('v3.namespace.pages.smartImport.extract')}
            </Button>
            <Upload
              accept=".txt,.csv,.xlsx"
              maxCount={1}
              showUploadList={false}
              disabled={extracting}
              beforeUpload={(file) => {
                void extractFile(file)
                return false
              }}
            >
              <Button disabled={extracting}>
                {t('v3.namespace.pages.smartImport.upload')}
              </Button>
            </Upload>
          </Space>
        </Form.Item>
      </Form>
      {hasPreview && rows.length === 0 && (
        <Alert
          type="info"
          showIcon
          message={t('v3.namespace.pages.smartImport.empty')}
        />
      )}
      {hasPreview && rows.length > 0 && (
        <div>
          <Typography.Title level={5}>
            {t('v3.namespace.pages.smartImport.previewTitle')}
          </Typography.Title>
          <Table<InternalRow<T>>
            size="small"
            rowKey="key"
            columns={tableColumns}
            dataSource={rows}
            pagination={false}
            rowSelection={{
              selectedRowKeys: selectedKeys,
              onChange: (keys) => setSelectedKeys(keys.map(Number)),
              getCheckboxProps: (row) => ({ disabled: row.item.status !== 'ready' }),
            }}
          />
        </div>
      )}
    </Modal>
  )
}
