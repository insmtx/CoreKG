import { createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import type { PluginConfigSchema } from '@corekg/contracts'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  initialSchemaValue,
  schemaHasUnsupported,
  validateSchemaValue,
} from '../src/v3/components/schemaFormUtils'
import { SchemaForm } from '../src/v3/components/SchemaForm'
import { initTestI18n } from './i18n'
import i18n from '../src/locales'

const parserSchema: PluginConfigSchema = {
  type: 'object',
  properties: {
    chain: {
      type: 'array',
      minItems: 1,
      items: { type: 'string', enum: ['mineru', 'plaintext', 'excel'] },
    },
  },
  required: ['chain'],
  additionalProperties: false,
}

const indexSchema: PluginConfigSchema = {
  type: 'object',
  properties: {
    chunkerVersion: { type: 'string', minLength: 1, default: 'v1' },
    modelProfileId: { type: 'integer', exclusiveMinimum: 0, maximum: 9007199254740991 },
  },
  required: ['chunkerVersion'],
  additionalProperties: false,
}

const roots: Array<ReturnType<typeof createRoot>> = []

async function act(fn: () => Promise<void> | void) {
  const { act: reactAct } = await import('react')
  await reactAct(async () => {
    await fn()
  })
}

async function render(node: ReactNode) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }))
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(node)
  })
  return container
}

function setNativeValue(element: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  )?.set
  setter?.call(element, value)
  element.dispatchEvent(new Event('input', { bubbles: true }))
}

beforeAll(async () => {
  await initTestI18n()
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount())
  }
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  await i18n.changeLanguage('zh-CN')
})

describe('SchemaForm helpers', () => {
  it('fills defaults and validates required array items', () => {
    expect(initialSchemaValue(indexSchema)).toEqual({ chunkerVersion: 'v1' })
    expect(validateSchemaValue(parserSchema, {})).toMatchObject({ chain: expect.any(String) })
    expect(validateSchemaValue(parserSchema, { chain: [] })).toMatchObject({
      chain: expect.any(String),
    })
    expect(validateSchemaValue(parserSchema, { chain: ['mineru'] })).toEqual({})
  })

  it('validates string length, pattern and integer bounds', () => {
    const schema: PluginConfigSchema = {
      type: 'object',
      properties: {
        code: { type: 'string', minLength: 2, maxLength: 4, pattern: '^[A-Z]+$' },
        count: { type: 'integer', minimum: 1, maximum: 5 },
        ratio: { type: 'number', exclusiveMinimum: 0, maximum: 1 },
        flag: { type: 'boolean' },
      },
      required: ['code', 'count', 'ratio', 'flag'],
      additionalProperties: false,
    }
    expect(validateSchemaValue(schema, { code: 'A', count: 0, ratio: 0, flag: true })).toEqual({
      code: expect.any(String),
      count: expect.any(String),
      ratio: expect.any(String),
    })
    expect(validateSchemaValue(schema, { code: 'AB', count: 1.5, ratio: 1, flag: true })).toEqual({
      count: expect.any(String),
    })
    expect(validateSchemaValue(schema, { code: 'ABCDE', count: 6, ratio: 0.5, flag: true })).toEqual({
      code: expect.any(String),
      count: expect.any(String),
    })
    expect(
      validateSchemaValue(schema, { code: 'AB', count: 2, ratio: 0.5, flag: false }),
    ).toEqual({})
  })

  it('flags unsupported nested schemas', () => {
    const nested: PluginConfigSchema = {
      type: 'object',
      properties: {
        nested: { type: 'string' },
      },
      additionalProperties: false,
      unsupported: true,
    }
    expect(schemaHasUnsupported(nested)).toBe(true)
    const arrayObject: PluginConfigSchema = {
      type: 'object',
      properties: {
        items: { type: 'array', items: { type: 'string' } },
      },
    }
    expect(schemaHasUnsupported(arrayObject)).toBe(true)
    expect(schemaHasUnsupported(parserSchema)).toBe(false)
  })
})

describe('SchemaForm component', () => {
  it('renders no-config text for an empty schema', async () => {
    const container = await render(
      createElement(SchemaForm, {
        schema: { type: 'object', properties: {}, additionalProperties: false },
        value: {},
        onChange: () => {},
      }),
    )
    expect(container.textContent).toContain('该插件没有可配置项')
  })

  it('renders an unsupported alert instead of a JSON field', async () => {
    const container = await render(
      createElement(SchemaForm, {
        schema: {
          type: 'object',
          properties: {},
          additionalProperties: false,
          unsupported: true,
        },
        value: {},
        onChange: () => {},
      }),
    )
    expect(container.textContent).toContain('当前插件配置包含暂不支持的字段')
    expect(container.querySelector('textarea')).toBeNull()
  })

  it('renders parser chain selection and emits updated array order', async () => {
    let current: Record<string, unknown> = { chain: ['plaintext'] }
    const onChange = (next: Record<string, unknown>) => {
      current = next
    }
    const container = await render(
      createElement(SchemaForm, {
        schema: parserSchema,
        value: current,
        onChange,
      }),
    )
    expect(container.textContent).toContain('plaintext')
    expect(container.querySelector('.ant-select-multiple')).not.toBeNull()
    const selector = container.querySelector<HTMLElement>('.ant-select-selector')
    await act(async () => {
      selector?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })
    const option = Array.from(document.querySelectorAll<HTMLElement>('.ant-select-item-option')).find(
      (item) => item.textContent?.includes('mineru'),
    )
    await act(async () => {
      option?.click()
    })
    expect(current.chain).toEqual(['plaintext', 'mineru'])
  })

  it('renders default string input and integer input with validation error slot', async () => {
    const changes: Array<Record<string, unknown>> = []
    const container = await render(
      createElement(SchemaForm, {
        schema: indexSchema,
        value: { chunkerVersion: 'v1' },
        onChange: (next: Record<string, unknown>) => {
          changes.push(next)
        },
        errors: { chunkerVersion: '字段错误' },
      }),
    )
    const input = container.querySelector<HTMLInputElement>('input')
    expect(input?.value).toBe('v1')
    expect(container.textContent).toContain('字段错误')
    await act(async () => {
      if (input !== null) setNativeValue(input, 'v2')
    })
    expect(changes.at(-1)).toEqual({ chunkerVersion: 'v2' })
  })

  it('disables fields when disabled', async () => {
    const container = await render(
      createElement(SchemaForm, {
        schema: parserSchema,
        value: { chain: [] },
        onChange: () => {},
        disabled: true,
      }),
    )
    expect(container.querySelector('.ant-select-disabled')).not.toBeNull()
  })
})
