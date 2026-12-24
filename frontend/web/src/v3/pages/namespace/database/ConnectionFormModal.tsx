import { useEffect, useState } from 'react'
import { Alert, Button, Form, Input, Modal, Select, Space, Typography } from 'antd'
import type { DatabaseConnectionResponse, DatabaseDriver } from '@corekg/contracts'
import {
  testDatabaseDraft,
  type CreateDatabaseConnectionRequest,
  type DatabaseConnectionTestResponse,
  type DatabaseTableRequest,
} from '@/api/v3/domains/database'
import { color, fontSize, space } from '../../../design/tokens'

export type ConnectionFormValues = {
  name?: string
  driver: DatabaseDriver
  dsn_ref: string
  schema_name?: string
  tables_json?: string
}

export function parseTablesJson(text: string | undefined): DatabaseTableRequest[] {
  if (text === undefined || text.trim() === '') return []
  const parsed: unknown = JSON.parse(text)
  if (!Array.isArray(parsed)) {
    throw new Error('表清单必须是 JSON 数组；留空表示整 Schema')
  }
  return parsed.map((item) => {
    if (typeof item !== 'object' || item === null) {
      throw new Error('表清单每一项必须是对象')
    }
    const table = item as Record<string, unknown>
    const columns = Array.isArray(table.columns) ? (table.columns as unknown[]) : undefined
    const keyColumns = Array.isArray(table.key_columns) ? (table.key_columns as unknown[]) : undefined
    if (
      typeof table.name !== 'string' ||
      table.name === '' ||
      columns === undefined ||
      columns.length === 0 ||
      !columns.every((column) => typeof column === 'string') ||
      (table.primary_key !== undefined &&
        (typeof table.primary_key !== 'string' || table.primary_key === '')) ||
      (table.key_columns !== undefined &&
        (keyColumns === undefined ||
          keyColumns.length === 0 ||
          !keyColumns.every((column) => typeof column === 'string' && column !== '')))
    ) {
      throw new Error('每张表需要 name 与非空字符串数组 columns；可选 primary_key 或 key_columns')
    }
    const names = columns as string[]
    return {
      name: table.name,
      ...(typeof table.primary_key === 'string' ? { primary_key: table.primary_key } : {}),
      ...(keyColumns === undefined ? {} : { key_columns: keyColumns as string[] }),
      columns: names,
      ...(typeof table.where === 'string' && table.where !== '' ? { where: table.where } : {}),
    }
  })
}

export function createRequestFromForm(
  values: ConnectionFormValues,
): CreateDatabaseConnectionRequest {
  const name = values.name?.trim() ?? ''
  const schemaName = values.schema_name?.trim() ?? ''
  return {
    ...(name === '' ? {} : { name }),
    driver: values.driver,
    dsn_ref: values.dsn_ref.trim(),
    ...(schemaName === '' ? {} : { schema_name: schemaName }),
    allowed_tables: parseTablesJson(values.tables_json),
  }
}

export async function testConnectionDraft(
  namespaceId: string,
  values: ConnectionFormValues,
): Promise<DatabaseConnectionTestResponse> {
  return testDatabaseDraft(namespaceId, createRequestFromForm(values))
}

interface ConnectionFormModalProps {
  open: boolean
  editing: DatabaseConnectionResponse | null
  saving: boolean
  namespaceId: string
  onCancel: () => void
  onSubmit: (values: ConnectionFormValues) => Promise<void>
}

export function ConnectionFormModal({
  open,
  editing,
  saving,
  namespaceId,
  onCancel,
  onSubmit,
}: ConnectionFormModalProps) {
  const [form] = Form.useForm<ConnectionFormValues>()
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<{
    kind: 'success' | 'error'
    message: string
  } | null>(null)

  useEffect(() => {
    if (!open) return
    setTestResult(null)
    setTesting(false)
    form.setFieldsValue(
      editing !== null
        ? {
            name: editing.name,
            driver: editing.driver,
            dsn_ref: editing.dsn_ref,
            schema_name: editing.schema_name,
            tables_json:
              editing.allowed_tables.length === 0
                ? ''
                : JSON.stringify(editing.allowed_tables, null, 2),
          }
        : {
            name: '',
            driver: 'postgres',
            dsn_ref: '',
            schema_name: '',
            tables_json: '',
          },
    )
  }, [editing, form, open])

  async function runTest() {
    try {
      await form.validateFields(['driver', 'dsn_ref'])
    } catch {
      return
    }
    setTesting(true)
    setTestResult(null)
    try {
      const result = await testConnectionDraft(namespaceId, form.getFieldsValue())
      if (result.connection_status === 'valid') {
        setTestResult({ kind: 'success', message: '连接测试通过' })
      } else {
        setTestResult({
          kind: 'error',
          message: result.failure_reason !== '' ? result.failure_reason : '连接测试失败',
        })
      }
    } catch (caught) {
      setTestResult({
        kind: 'error',
        message: caught instanceof Error ? caught.message : '连接测试失败',
      })
    } finally {
      setTesting(false)
    }
  }

  return (
    <Modal
      title={editing !== null ? '编辑数据库连接' : '新建数据库连接'}
      open={open}
      onCancel={onCancel}
      onOk={() => void form.submit()}
      okText='保存'
      cancelText='取消'
      confirmLoading={saving}
      destroyOnHidden
    >
      <Form
        form={form}
        layout='vertical'
        style={{ marginTop: space.lg }}
        onFinish={(values) => void onSubmit(values)}
      >
        <Form.Item
          name='name'
          label='名称'
          rules={[{ required: true, message: '请输入连接名称' }]}
        >
          <Input aria-label='连接名称' maxLength={128} placeholder='例如：erp' />
        </Form.Item>
        <Form.Item
          name='driver'
          label='驱动'
          rules={[{ required: true, message: '请选择驱动' }]}
          extra={editing !== null ? '驱动创建后不可修改' : undefined}
        >
          <Select
            aria-label='驱动'
            disabled={editing !== null}
            options={[
              { value: 'postgres', label: 'PostgreSQL' },
              { value: 'mysql', label: 'MySQL' },
              { value: 'mariadb', label: 'MariaDB' },
              { value: 'sqlite', label: 'SQLite' },
              { value: 'clickhouse', label: 'ClickHouse' },
            ]}
          />
        </Form.Item>
        <Form.Item
          name='dsn_ref'
          label='DSN 引用'
          extra='填写环境变量名（SOURCE_*），不填写连接串本身；SQLite 指向服务器本地受控绝对路径。'
          rules={[
            { required: true, message: '请输入 DSN 引用' },
            {
              pattern: /^SOURCE_[A-Z0-9_]+$/,
              message: '引用需形如 SOURCE_ERP（环境变量名，不填写连接串本身）',
            },
          ]}
        >
          <Input aria-label='DSN 引用' placeholder='SOURCE_ERP' />
        </Form.Item>
        <Form.Item
          name='schema_name'
          label='Schema'
          extra='留空使用驱动默认 Schema'
          rules={[
            {
              pattern: /^(?:[A-Za-z_][A-Za-z0-9_]*)?$/,
              message: 'Schema 只能包含字母、数字与下划线，且不以数字开头',
            },
          ]}
        >
          <Input aria-label='Schema 名称' maxLength={128} placeholder='public' />
        </Form.Item>
        <Form.Item
          name='tables_json'
          label='表清单（JSON，可选）'
          extra='留空表示整 Schema（不限制表白名单）。示例：[{"name":"orders","primary_key":"id","columns":["id","name"],"where":"tenant_id = 3"}]'
          rules={[
            {
              validator: (_, value: string | undefined) => {
                try {
                  parseTablesJson(value)
                  return Promise.resolve()
                } catch (caught) {
                  return Promise.reject(
                    caught instanceof Error ? caught : new Error('表清单格式不正确'),
                  )
                }
              },
            },
          ]}
        >
          <Input.TextArea aria-label='表清单 JSON' rows={6} spellCheck={false} />
        </Form.Item>
        <Space direction='vertical' size={space.sm} style={{ width: '100%' }}>
          <Space wrap>
            <Button loading={testing} disabled={saving} onClick={() => void runTest()}>
              测试连接
            </Button>
            <Typography.Text style={{ color: color.textTertiary, fontSize: fontSize.small }}>
              保存前可先测试未保存的配置
            </Typography.Text>
          </Space>
          {testResult !== null && (
            <Alert
              type={testResult.kind === 'success' ? 'success' : 'error'}
              showIcon
              message={testResult.message}
            />
          )}
        </Space>
      </Form>
    </Modal>
  )
}
