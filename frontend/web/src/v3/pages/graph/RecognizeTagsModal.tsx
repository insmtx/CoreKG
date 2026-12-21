import { useEffect, useState } from 'react'
import { App, Button, Checkbox, Input, Modal, Space, Table, Tag } from 'antd'
import { useTranslation } from 'react-i18next'
import {
  importTemplate,
  recognizeGraphEntityTypes,
  type GraphProperty,
} from '@/api/v3/domains/graph'

interface Row {
  key: string
  name: string
  description: string
  properties: GraphProperty[]
  selected: boolean
}

export function RecognizeTagsModal(props: {
  open: boolean
  graphId: string
  namespaceId: string
  existingNames: string[]
  onClose: () => void
  onImported: () => Promise<void>
}) {
  const { open, graphId, namespaceId, existingNames, onClose, onImported } = props
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [step, setStep] = useState<'input' | 'preview'>('input')
  const [input, setInput] = useState('')
  const [recognizing, setRecognizing] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [rows, setRows] = useState<Row[]>([])

  useEffect(() => {
    if (!open) return
    setStep('input')
    setInput('')
    setRows([])
    setRecognizing(false)
    setSubmitting(false)
  }, [open])

  const existingSet = new Set(existingNames.map((name) => name.trim().toLowerCase()))
  const isDuplicate = (name: string) => existingSet.has(name.trim().toLowerCase())
  const importable = rows.filter(
    (row) => row.selected && row.name.trim() !== '' && !isDuplicate(row.name),
  )

  const recognize = async () => {
    const text = input.trim()
    if (text === '') return
    setRecognizing(true)
    try {
      const result = await recognizeGraphEntityTypes(text, namespaceId)
      setRows(
        result.items.map((item, index) => ({
          key: `${index}-${item.name}`,
          name: item.name,
          description: item.description,
          properties: item.properties,
          selected: !isDuplicate(item.name),
        })),
      )
      setStep('preview')
    } catch (error) {
      message.error(
        error instanceof Error ? error.message : t('v3.namespace.pages.graph.recognize.failed'),
      )
    } finally {
      setRecognizing(false)
    }
  }

  const submit = async () => {
    if (importable.length === 0) return
    setSubmitting(true)
    try {
      await importTemplate(graphId, {
        tags: importable.map((row) => ({
          name: row.name.trim(),
          description: row.description,
          properties: row.properties,
        })),
        edges: [],
      })
      message.success(t('v3.namespace.pages.graph.recognize.created'))
      await onImported()
      onClose()
    } catch (error) {
      message.error(
        error instanceof Error
          ? error.message
          : t('v3.namespace.pages.graph.recognize.createFailed'),
      )
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal
      title={t('v3.namespace.pages.graph.recognize.title')}
      open={open}
      width={760}
      onCancel={recognizing || submitting ? undefined : onClose}
      destroyOnClose
      footer={
        step === 'input' ? (
          <Space>
            <Button onClick={onClose}>{t('v3.namespace.pages.graph.common.cancel')}</Button>
            <Button
              type="primary"
              loading={recognizing}
              disabled={input.trim() === ''}
              onClick={() => void recognize()}
            >
              {t('v3.namespace.pages.graph.recognize.start')}
            </Button>
          </Space>
        ) : (
          <Space>
            <Button disabled={submitting} onClick={() => setStep('input')}>
              {t('v3.namespace.pages.graph.recognize.back')}
            </Button>
            <Button
              type="primary"
              loading={submitting}
              disabled={importable.length === 0}
              onClick={() => void submit()}
            >
              {t('v3.namespace.pages.graph.recognize.batchCreate')}
            </Button>
          </Space>
        )
      }
    >
      {step === 'input' ? (
        <Input.TextArea
          rows={10}
          value={input}
          maxLength={20000}
          placeholder={t('v3.namespace.pages.graph.recognize.placeholder')}
          onChange={(event) => setInput(event.target.value)}
        />
      ) : (
        <Table<Row>
          rowKey="key"
          size="small"
          pagination={false}
          dataSource={rows}
          columns={[
            {
              title: '',
              width: 40,
              render: (_, row) => {
                const duplicate = isDuplicate(row.name)
                return (
                  <Checkbox
                    checked={row.selected && !duplicate}
                    disabled={duplicate}
                    onChange={(event) =>
                      setRows((current) =>
                        current.map((item) =>
                          item.key === row.key ? { ...item, selected: event.target.checked } : item,
                        ),
                      )
                    }
                  />
                )
              },
            },
            {
              title: t('v3.namespace.pages.graph.recognize.typeName'),
              width: 180,
              render: (_, row) => (
                <Input
                  value={row.name}
                  maxLength={64}
                  onChange={(event) =>
                    setRows((current) =>
                      current.map((item) =>
                        item.key === row.key ? { ...item, name: event.target.value } : item,
                      ),
                    )
                  }
                />
              ),
            },
            {
              title: t('v3.namespace.pages.graph.common.description'),
              render: (_, row) => (
                <Input
                  value={row.description}
                  maxLength={2000}
                  onChange={(event) =>
                    setRows((current) =>
                      current.map((item) =>
                        item.key === row.key ? { ...item, description: event.target.value } : item,
                      ),
                    )
                  }
                />
              ),
            },
            {
              title: t('v3.namespace.pages.graph.common.properties'),
              width: 180,
              render: (_, row) => {
                const duplicate = isDuplicate(row.name)
                return (
                  <Space size={4} wrap>
                    {duplicate ? <Tag color="orange">{t('v3.namespace.pages.graph.recognize.duplicate')}</Tag> : null}
                    <span>
                      {row.properties.length === 0
                        ? '-'
                        : row.properties
                            .map((property) => `${property.name}:${property.type}`)
                            .join(', ')}
                    </span>
                  </Space>
                )
              },
            },
            {
              title: t('v3.namespace.pages.graph.common.actions'),
              width: 64,
              render: (_, row) => (
                <Button
                  type="link"
                  danger
                  size="small"
                  onClick={() =>
                    setRows((current) => current.filter((item) => item.key !== row.key))
                  }
                >
                  {t('v3.namespace.pages.graph.recognize.delete')}
                </Button>
              ),
            },
          ]}
        />
      )}
    </Modal>
  )
}
