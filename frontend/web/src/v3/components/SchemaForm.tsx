import type { PluginConfigSchema } from '@corekg/contracts'
import { Alert, Form, Input, InputNumber, Select, Switch, Typography } from 'antd'
import { useTranslation } from 'react-i18next'
import { space } from '../design/tokens'
import { isFieldUnsupported } from './schemaFormUtils'

export interface SchemaFormProps {
  schema: PluginConfigSchema
  value: Record<string, unknown>
  onChange: (next: Record<string, unknown>) => void
  disabled?: boolean
  errors?: Record<string, string>
}

export function SchemaForm({
  schema,
  value,
  onChange,
  disabled = false,
  errors = {},
}: SchemaFormProps) {
  const { t } = useTranslation('pages')
  const properties = Object.entries(schema.properties)

  if (schema.unsupported === true || properties.some(([, field]) => isFieldUnsupported(field))) {
    return (
      <Alert
        type="warning"
        showIcon
        message={t('v3.namespace.common.unsupportedField')}
      />
    )
  }
  if (properties.length === 0) {
    return (
      <Typography.Text type="secondary">
        {t('v3.namespace.common.noConfigurableFields')}
      </Typography.Text>
    )
  }

  const setValue = (key: string, next: unknown) => {
    onChange({ ...value, [key]: next })
  }

  return (
    <Form layout="vertical" component="div" style={{ display: 'flex', flexDirection: 'column', gap: space.sm }}>
      {properties.map(([key, field]) => {
        const fieldValue = value[key]
        const error = errors[key]
        const label = (
          <span>
            <Typography.Text code>{key}</Typography.Text>
          </span>
        )
        const help = field.description
        let control: JSX.Element
        if (field.type === 'boolean') {
          control = (
            <Switch
              checked={fieldValue === true}
              disabled={disabled}
              aria-label={key}
              onChange={(checked) => setValue(key, checked)}
            />
          )
        } else if (field.type === 'array') {
          const options = (field.items?.enum ?? []).map((item) => ({
            label: String(item),
            value: item as string,
          }))
          control = (
            <Select
              mode="multiple"
              disabled={disabled}
              aria-label={key}
              style={{ width: '100%' }}
              value={Array.isArray(fieldValue) ? (fieldValue as Array<string | number>) : []}
              options={options}
              onChange={(selected) => setValue(key, selected as unknown[])}
              placeholder={field.description}
            />
          )
        } else if (field.type === 'string' && field.enum !== undefined) {
          control = (
            <Select
              disabled={disabled}
              aria-label={key}
              style={{ width: '100%' }}
              value={fieldValue as string | undefined}
              options={field.enum.map((item) => ({ label: String(item), value: item }))}
              onChange={(selected) => setValue(key, selected)}
            />
          )
        } else if (field.type === 'string') {
          control = (
            <Input
              disabled={disabled}
              aria-label={key}
              value={typeof fieldValue === 'string' ? fieldValue : ''}
              onChange={(event) => setValue(key, event.target.value)}
            />
          )
        } else {
          control = (
            <InputNumber
              disabled={disabled}
              aria-label={key}
              style={{ width: '100%' }}
              precision={field.type === 'integer' ? 0 : undefined}
              min={field.minimum ?? (field.exclusiveMinimum === undefined ? undefined : field.exclusiveMinimum + 1)}
              max={field.maximum}
              value={typeof fieldValue === 'number' ? fieldValue : undefined}
              onChange={(next) => setValue(key, next ?? undefined)}
            />
          )
        }
        return (
          <Form.Item
            key={key}
            label={label}
            help={error ?? help}
            validateStatus={error === undefined ? undefined : 'error'}
            required={schema.required?.includes(key) === true}
            style={{ marginBottom: 0 }}
          >
            {control}
          </Form.Item>
        )
      })}
    </Form>
  )
}
