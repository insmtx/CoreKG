import { useEffect } from 'react'
import { App, Button, Form, Input, Modal, Select, Space } from 'antd'
import { useTranslation } from 'react-i18next'
import {
  createEdge,
  createTag,
  updateEdge,
  updateTag,
  type GraphEdge,
  type GraphProperty,
  type GraphTag,
} from '@/api/v3/domains/graph'

/**
 * Graph-local ontology CRUD modals (task 2.6 ruling 4), shared by the edit
 * page and the ontology page. Local properties stay name/type/required —
 * the local API has no enum support.
 */
export const PROPERTY_TYPES = ['string', 'number', 'time', 'bool'] as const

export function LocalTagModal(props: {
  graphId: string
  value: GraphTag | 'new' | null
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const { graphId, value, onClose, onSaved } = props
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [form] = Form.useForm<{
    name: string
    description?: string
    properties?: GraphProperty[]
  }>()
  const editing = value !== 'new' && value !== null

  useEffect(() => {
    if (value === null) return
    if (value === 'new') {
      form.resetFields()
      return
    }
    form.setFieldsValue({
      name: value.tag_name,
      description: value.description,
      properties: value.properties,
    })
  }, [form, value])

  return (
    <Modal
      title={
        editing
          ? t('v3.namespace.pages.graph.edit.editEntityType')
          : t('v3.namespace.pages.graph.edit.createEntityType')
      }
      open={value !== null}
      onCancel={onClose}
      destroyOnClose
      onOk={async () => {
        const values = await form.validateFields()
        try {
          if (editing) {
            await updateTag(graphId, value.tag_id, values)
          } else {
            await createTag(graphId, values)
          }
          message.success(t('v3.namespace.pages.graph.common.saved'))
          onClose()
          await onSaved()
        } catch (error) {
          message.error(
            error instanceof Error
              ? error.message
              : t('v3.namespace.pages.graph.common.saveFailed'),
          )
        }
      }}
    >
      <Form form={form} layout="vertical" className="mt-4">
        <Form.Item name="name" label={t('v3.namespace.pages.graph.common.name')} rules={[{ required: true }]}>
          <Input maxLength={64} />
        </Form.Item>
        <Form.Item name="description" label={t('v3.namespace.pages.graph.common.description')}>
          <Input maxLength={2000} />
        </Form.Item>
        <Form.List name="properties">
          {(fields, { add, remove }) => (
            <div className="flex flex-col gap-2">
              <div className="flex items-center">
                <span className="font-medium">
                  {t('v3.namespace.pages.graph.common.properties')}
                </span>
                <Button size="small" className="ml-auto" onClick={() => add({ type: 'string' })}>
                  {t('v3.namespace.pages.graph.edit.addProperty')}
                </Button>
              </div>
              {fields.map((field) => (
                <Space key={field.key} align="baseline">
                  <Form.Item
                    name={[field.name, 'name']}
                    rules={[
                      {
                        required: true,
                        message: t('v3.namespace.pages.graph.common.propertyNameRequired'),
                      },
                    ]}
                    noStyle
                  >
                    <Input placeholder={t('v3.namespace.pages.graph.common.propertyNamePlaceholder')} style={{ width: 140 }} />
                  </Form.Item>
                  <Form.Item name={[field.name, 'type']} noStyle>
                    <Select
                      options={PROPERTY_TYPES.map((value) => ({
                        value,
                        label: t(`v3.namespace.pages.graph.edit.propertyTypes.${value}`),
                      }))}
                      style={{ width: 100 }}
                    />
                  </Form.Item>
                  <Form.Item name={[field.name, 'required']} valuePropName="checked" noStyle>
                    <Select
                      style={{ width: 90 }}
                      options={[
                        { value: true, label: t('v3.namespace.pages.graph.common.required') },
                        { value: false, label: t('v3.namespace.pages.graph.common.optional') },
                      ]}
                    />
                  </Form.Item>
                  <a onClick={() => remove(field.name)}>
                    {t('v3.namespace.pages.graph.common.delete')}
                  </a>
                </Space>
              ))}
            </div>
          )}
        </Form.List>
      </Form>
    </Modal>
  )
}

export function LocalEdgeModal(props: {
  graphId: string
  tags: GraphTag[]
  value: GraphEdge | 'new' | null
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const { graphId, tags, value, onClose, onSaved } = props
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const [form] = Form.useForm<{
    name: string
    source_tag_id?: number
    target_tag_id?: number
  }>()
  const editing = value !== 'new' && value !== null

  useEffect(() => {
    if (value === null) return
    if (value === 'new') {
      form.resetFields()
      return
    }
    form.setFieldsValue({
      name: value.name,
      source_tag_id: value.source_tag_id ?? undefined,
      target_tag_id: value.target_tag_id ?? undefined,
    })
  }, [form, value])

  const tagOptions = tags.map((tag) => ({ value: tag.tag_id, label: tag.tag_name }))

  return (
    <Modal
      title={
        editing
          ? t('v3.namespace.pages.graph.edit.editRelationType')
          : t('v3.namespace.pages.graph.edit.createRelationType')
      }
      open={value !== null}
      onCancel={onClose}
      destroyOnClose
      onOk={async () => {
        const values = await form.validateFields()
        try {
          if (editing) {
            await updateEdge(graphId, value.edge_id, {
              source_tag_id: values.source_tag_id ?? null,
              target_tag_id: values.target_tag_id ?? null,
            })
          } else {
            await createEdge(graphId, values)
          }
          message.success(t('v3.namespace.pages.graph.common.saved'))
          onClose()
          await onSaved()
        } catch (error) {
          message.error(
            error instanceof Error
              ? error.message
              : t('v3.namespace.pages.graph.common.saveFailed'),
          )
        }
      }}
    >
      <Form form={form} layout="vertical" className="mt-4">
        <Form.Item name="name" label={t('v3.namespace.pages.graph.common.name')} rules={[{ required: true }]}>
          <Input maxLength={64} disabled={editing} />
        </Form.Item>
        <Form.Item
          name="source_tag_id"
          label={t('v3.namespace.pages.graph.common.sourceType')}
        >
          <Select allowClear options={tagOptions} />
        </Form.Item>
        <Form.Item
          name="target_tag_id"
          label={t('v3.namespace.pages.graph.common.targetType')}
        >
          <Select allowClear options={tagOptions} />
        </Form.Item>
      </Form>
    </Modal>
  )
}
