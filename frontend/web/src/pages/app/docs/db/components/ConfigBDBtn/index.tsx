import { FC } from 'react'
import { Alert, App, Button, Form, Input, InputNumber, Modal } from 'antd'
import { useBoolean, useRequest } from 'ahooks'
import { cn } from '@/utils'
import {
  createForestDBInstance,
  DatabaseInfo,
  getForestDBInstance,
  modifyForestDBInstance,
  testForestDBInstanceConnection,
} from '@/api/knowledge'
import SettingIcon from '../../images/setting.svg?react'
import styles from '../../styles.module.scss'

/** 配置数据库按钮 */
export const ConfigBDBtn: FC<
  Style & { forest_id: number; afterConfig: () => void }
> = (props) => {
  const { forest_id, afterConfig, className, style } = props
  const [open, { toggle }] = useBoolean()
  const { data, loading, run, error } = useRequest(async () => {
    const res = await getForestDBInstance({ forest_id })
    // 判断是否存在实例
    if (!res.forest_db_instance_id) return undefined
    return res
  })

  return (
    <>
      <Button
        className={cn(className, styles.createBtn)}
        style={style}
        onClick={toggle}
        loading={loading}
        disabled={Boolean(error)}
      >
        <SettingIcon className={styles.createBtnIcon} />
        配置数据库
      </Button>
      {open ? (
        <ConfigBDModal
          forest_id={forest_id}
          originConfig={data}
          onCancel={toggle}
          afterConfig={() => {
            run()
            afterConfig()
          }}
        />
      ) : null}
    </>
  )
}

const DBFormItem = Form.Item<DatabaseInfo>

function validateTables(_: unknown, value: string): Promise<void> {
  try {
    const tables = JSON.parse(value)
    if (!Array.isArray(tables) || tables.length === 0) throw new Error()
    for (const table of tables) {
      if (
        typeof table?.name !== 'string' ||
        (table?.primary_key !== undefined && typeof table?.primary_key !== 'string') ||
        (table?.key_columns !== undefined &&
          (!Array.isArray(table.key_columns) ||
            table.key_columns.length === 0 ||
            !table.key_columns.every((column: unknown) => typeof column === 'string'))) ||
        !Array.isArray(table?.columns) ||
        table.columns.length === 0
      ) {
        throw new Error()
      }
    }
  } catch {
    return Promise.reject(new Error('请填写合法的表配置 JSON'))
  }
  return Promise.resolve()
}

const ConfigBDModal: FC<{
  onCancel: () => void
  forest_id: number
  afterConfig: () => void
  originConfig?: any
}> = (props) => {
  const { message } = App.useApp()
  const { forest_id, onCancel, afterConfig, originConfig } = props
  const [form] = Form.useForm<DatabaseInfo>()

  const {
    loading: testing,
    run: testConnect,
    data: status,
    mutate,
  } = useRequest(
    async () => {
      const dbInfo = await form.validateFields()
      const { connection_status, failure_reason } =
        await testForestDBInstanceConnection({
          ...dbInfo,
          forest_id,
        })
      if (connection_status === 'valid') {
        message.success('测试成功')
        return 'success'
      } else {
        message.error(`测试失败，原因为: ${failure_reason}`)
        return 'error'
      }
    },
    {
      manual: true,
    },
  )
  const { loading: submiting, run: submit } = useRequest(
    async () => {
      const dbInfo = await form.validateFields()
      if (originConfig) {
        await modifyForestDBInstance({ ...dbInfo, forest_id })
        message.success('修改成功')
      } else {
        await createForestDBInstance({ ...dbInfo, forest_id })
        message.success('创建成功')
      }
      onCancel()
      afterConfig()
    },
    {
      manual: true,
    },
  )
  return (
    <Modal
      title='数据库数据源'
      open
      onCancel={onCancel}
      keyboard={false}
      maskClosable={false}
      destroyOnHidden
      footer={null}
    >
      <Alert
        className='mb-4'
        type='info'
        showIcon
        message='连接凭据只从服务器环境变量读取，这里填写变量名；支持 PostgreSQL / MySQL 只读账号。'
      />
      <Form
        autoComplete='off'
        form={form}
        requiredMark={false}
        initialValues={originConfig}
        onValuesChange={() => mutate(undefined)}
      >
        <DBFormItem
          label='数据源名称'
          name='name'
          rules={[{ required: true, message: '请输入数据源名称' }]}
        >
          <Input placeholder='例如 orders' />
        </DBFormItem>
        <DBFormItem
          label='DSN 环境变量名'
          name='dsnRef'
          rules={[
            { required: true, message: '请输入 DSN 环境变量名' },
            {
              pattern: /^SOURCE_[A-Z0-9_]+$/,
              message: '必须以 SOURCE_ 开头，且只含大写字母、数字和下划线',
            },
          ]}
        >
          <Input placeholder='例如 SOURCE_MYSQL_ORDERS' />
        </DBFormItem>
        <DBFormItem
          label='Schema'
          name='schema'
          rules={[
            { required: true, message: '请输入 schema' },
            {
              pattern: /^[A-Za-z_][A-Za-z0-9_]*$/,
              message: 'schema 只能是字母、数字和下划线',
            },
          ]}
        >
          <Input placeholder='例如 public' />
        </DBFormItem>
        <DBFormItem
          label='表配置'
          name='tables'
          rules={[
            { required: true, message: '请输入表配置' },
            { validator: validateTables },
          ]}
        >
          <Input.TextArea
            rows={6}
            placeholder={`[{"name":"orders","primary_key":"id","columns":["id","amount"]}]`}
          />
        </DBFormItem>
        <DBFormItem
          label='每批行数'
          name='batchSize'
          rules={[{ type: 'number', min: 1, max: 1000 }]}
        >
          <InputNumber
            placeholder='默认 200'
            controls={false}
            className='w-40'
          />
        </DBFormItem>
        {status ? (
          <Alert
            type={status}
            message={`连接测试${status === 'success' ? '成功' : '失败'}`}
            showIcon
            closable
          />
        ) : null}
        <div className='flex gap-4 mt-4'>
          <Button
            onClick={() => {
              mutate(undefined)
              testConnect()
            }}
            loading={testing}
            disabled={submiting}
          >
            测试连接
          </Button>
          <Button
            className='ml-auto'
            onClick={onCancel}
            disabled={testing || submiting}
          >
            取消
          </Button>
          <Button
            onClick={submit}
            loading={submiting}
            disabled={testing}
            className='bg-[var(--color-primary)] hover:bg-[var(--color-primary)] text-[var(--color-bg-surface)]'
          >
            确定
          </Button>
        </div>
      </Form>
    </Modal>
  )
}
