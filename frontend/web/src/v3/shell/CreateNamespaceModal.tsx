import { useState, type ReactNode } from 'react'
import { Alert, App, Form, Input, Modal } from 'antd'
import { useTranslation } from 'react-i18next'
import type { NamespaceResponse } from '@corekg/contracts'
import { createNamespace } from '@/api/v3/domains/namespaces'
import { useNamespaceStore } from '../namespace/store'
import { space } from '../design/tokens'

export function CreateNamespaceModal(props: {
  open: boolean
  onCancel: () => void
  onCreated: (namespace: NamespaceResponse) => void
}): ReactNode {
  const { open, onCancel, onCreated } = props
  const { t } = useTranslation('pages')
  const { message } = App.useApp()
  const upsert = useNamespaceStore((state) => state.upsert)
  const [form] = Form.useForm<{ name: string }>()
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function close() {
    setError(null)
    form.resetFields()
    onCancel()
  }

  async function submit() {
    setError(null)
    const values = await form.validateFields()
    setCreating(true)
    try {
      const created = await createNamespace({ name: values.name.trim() })
      upsert(created)
      message.success(t('v3.namespace.pages.list.created'))
      form.resetFields()
      onCreated(created)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t('v3.namespace.pages.list.createFailed', { reason: '' }))
    } finally {
      setCreating(false)
    }
  }

  return (
    <Modal
      title={t('v3.namespace.pages.list.createTitle')}
      open={open}
      onCancel={close}
      onOk={() => void submit()}
      okText={t('v3.namespace.pages.list.ok')}
      cancelText={t('v3.namespace.pages.list.cancel')}
      confirmLoading={creating}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" style={{ marginTop: space.lg }}>
        <Form.Item
          name="name"
          label={t('v3.namespace.pages.list.nameLabel')}
          rules={[{ required: true, message: t('v3.namespace.pages.list.nameRequired') }]}
        >
          <Input
            aria-label={t('v3.namespace.pages.list.nameLabel')}
            maxLength={200}
            placeholder={t('v3.namespace.pages.list.namePlaceholder')}
          />
        </Form.Item>
        {error !== null && <Alert type="error" showIcon message={error} />}
      </Form>
    </Modal>
  )
}
