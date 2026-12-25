import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const locales = ['zh-CN', 'en-US', 'zh-TW', 'fr-FR']

function flatten(value: unknown, prefix = ''): string[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return [prefix]
  }
  return Object.entries(value).flatMap(([key, child]) => {
    const next = prefix === '' ? key : `${prefix}.${key}`
    return flatten(child, next)
  })
}

function v3KeysOf(locale: string): string[] {
  const path = resolve(process.cwd(), 'src/locales', locale, 'pages.json')
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as {
    v3?: unknown
  }
  return flatten(parsed.v3 ?? {}).sort()
}

describe('i18n v3 keys', () => {
  it('keeps v3 pages.json key sets aligned across all four locales', () => {
    const base = v3KeysOf('zh-CN')
    expect(base.length).toBeGreaterThan(0)
    for (const locale of locales.slice(1)) {
      expect(v3KeysOf(locale), `${locale}/pages.json v3`).toEqual(base)
    }
  })
})
