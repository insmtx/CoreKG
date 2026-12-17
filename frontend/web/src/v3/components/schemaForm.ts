import type { PluginConfigFieldSchema, PluginConfigSchema } from '@corekg/contracts'
import i18n from '@/locales'

export type SchemaErrorKey =
  | 'v3.namespace.common.requiredField'
  | 'v3.namespace.common.invalidNumber'
  | 'v3.namespace.common.invalidInteger'
  | 'v3.namespace.common.tooSmall'
  | 'v3.namespace.common.tooLarge'
  | 'v3.namespace.common.tooShort'
  | 'v3.namespace.common.tooLong'
  | 'v3.namespace.common.patternMismatch'
  | 'v3.namespace.common.minItems'
  | 'v3.namespace.common.invalidOption'

export function isFieldUnsupported(field: PluginConfigFieldSchema): boolean {
  if (field.type === 'string') return field.enum !== undefined && field.enum.length === 0
  if (field.type === 'number' || field.type === 'integer' || field.type === 'boolean') {
    return false
  }
  if (field.type === 'array') {
    return (
      field.items === undefined ||
      field.items.type !== 'string' ||
      field.items.enum === undefined ||
      field.items.enum.length === 0
    )
  }
  return true
}

export function schemaHasUnsupported(schema: PluginConfigSchema): boolean {
  if (schema.unsupported === true) return true
  return Object.values(schema.properties).some(isFieldUnsupported)
}

export function initialSchemaValue(schema: PluginConfigSchema): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const [key, field] of Object.entries(schema.properties)) {
    if (field.default !== undefined) {
      result[key] = field.default
    }
  }
  return result
}

function errorOf(
  field: PluginConfigFieldSchema,
  value: unknown,
  required: boolean,
  t: (key: SchemaErrorKey, options?: Record<string, unknown>) => string,
): string | undefined {
  if (field.type === 'boolean') {
    return required && typeof value !== 'boolean' ? t('v3.namespace.common.requiredField') : undefined
  }
  if (field.type === 'array') {
    const items = Array.isArray(value) ? value : []
    if (required && items.length === 0) return t('v3.namespace.common.requiredField')
    if (field.minItems !== undefined && items.length < field.minItems) {
      return t('v3.namespace.common.minItems', { min: field.minItems })
    }
    const allowed = field.items?.enum
    if (allowed !== undefined && items.some((item) => !allowed.includes(item as string))) {
      return t('v3.namespace.common.invalidOption')
    }
    return undefined
  }
  const empty =
    value === undefined ||
    value === null ||
    (typeof value === 'string' && value.trim() === '')
  if (empty) {
    return required ? t('v3.namespace.common.requiredField') : undefined
  }
  if (field.type === 'string') {
    if (typeof value !== 'string') return t('v3.namespace.common.invalidOption')
    if (field.enum !== undefined && !field.enum.includes(value)) {
      return t('v3.namespace.common.invalidOption')
    }
    if (field.minLength !== undefined && value.length < field.minLength) {
      return t('v3.namespace.common.tooShort', { min: field.minLength })
    }
    if (field.maxLength !== undefined && value.length > field.maxLength) {
      return t('v3.namespace.common.tooLong', { max: field.maxLength })
    }
    if (field.pattern !== undefined && !new RegExp(field.pattern).test(value)) {
      return t('v3.namespace.common.patternMismatch')
    }
    return undefined
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return t('v3.namespace.common.invalidNumber')
  }
  if (field.type === 'integer' && !Number.isInteger(value)) {
    return t('v3.namespace.common.invalidInteger')
  }
  if (field.minimum !== undefined && value < field.minimum) {
    return t('v3.namespace.common.tooSmall', { min: field.minimum })
  }
  if (field.exclusiveMinimum !== undefined && value <= field.exclusiveMinimum) {
    return t('v3.namespace.common.tooSmall', { min: field.exclusiveMinimum })
  }
  if (field.maximum !== undefined && value > field.maximum) {
    return t('v3.namespace.common.tooLarge', { max: field.maximum })
  }
  return undefined
}

export function validateSchemaValue(
  schema: PluginConfigSchema,
  value: Record<string, unknown>,
): Record<string, string> {
  const errors: Record<string, string> = {}
  const required = new Set(schema.required ?? [])
  for (const [key, field] of Object.entries(schema.properties)) {
    if (isFieldUnsupported(field)) continue
    const message = errorOf(field, value[key], required.has(key), translate)
    if (message !== undefined) errors[key] = message
  }
  return errors
}

const fallbackText: Record<string, string> = {
  'v3.namespace.common.requiredField': 'Required',
  'v3.namespace.common.invalidNumber': 'Enter a valid number',
  'v3.namespace.common.invalidInteger': 'Enter a whole number',
  'v3.namespace.common.tooSmall': 'Value must be at least {{min}}',
  'v3.namespace.common.tooLarge': 'Value must be at most {{max}}',
  'v3.namespace.common.tooShort': 'At least {{min}} characters',
  'v3.namespace.common.tooLong': 'At most {{max}} characters',
  'v3.namespace.common.patternMismatch': 'Invalid format',
  'v3.namespace.common.minItems': 'Select at least {{min}} items',
  'v3.namespace.common.invalidOption': 'Contains an invalid option',
}

function translate(key: SchemaErrorKey, options?: Record<string, unknown>): string {
  const text: unknown = i18n.isInitialized
    ? i18n.t(key, { ns: 'pages', ...(options ?? {}) })
    : key
  return typeof text === 'string' && text !== key ? text : format(key, options)
}

function format(key: SchemaErrorKey, options?: Record<string, unknown>): string {
  const template = fallbackText[key] ?? key
  if (options === undefined) return template
  return template.replace(/\{\{(\w+)\}\}/g, (_match, name: string) =>
    String(options[name] ?? ''),
  )
}
