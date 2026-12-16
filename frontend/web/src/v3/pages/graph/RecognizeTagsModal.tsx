import { useEffect, useState } from 'react'
import { App, Button, Checkbox, Input, Modal, Space, Table, Tag } from 'antd'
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
      message.error(error instanceof Error ? error.message : '识别失败')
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
      message.success('已批量创建')
      await onImported()
      onClose()
    } catch (error) {
      message.error(error instanceof Error ? error.message : '创建失败')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal
      title="快捷识别实体类型"
      open={open}
      width={760}
      onCancel={recognizing || submitting ? undefined : onClose}
      destroyOnClose
      footer={
        step === 'input' ? (
          <Space>
            <Button onClick={onClose}>取消</Button>
            <Button
              type="primary"
              loading={recognizing}
              disabled={input.trim() === ''}
              onClick={() => void recognize()}
            >
              开始识别
            </Button>
          </Space>
        ) : (
          <Space>
            <Button disabled={submitting} onClick={() => setStep('input')}>
              返回修改
            </Button>
            <Button
              type="primary"
              loading={submitting}
              disabled={importable.length === 0}
              onClick={() => void submit()}
            >
              批量创建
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
          placeholder="粘贴实体类型说明，例如：Material 材料（牌号/配方/批次）&#10;Component 组分（元素、单体、填料、助剂）"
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
              title: '类型名称',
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
              title: '描述',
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
              title: '属性',
              width: 180,
              render: (_, row) => {
                const duplicate = isDuplicate(row.name)
                return (
                  <Space size={4} wrap>
                    {duplicate ? <Tag color="orange">已存在</Tag> : null}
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
              title: '操作',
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
                  删除
                </Button>
              ),
            },
          ]}
        />
      )}
    </Modal>
  )
}
