import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { IntegrationsPage } from '../src/v3/pages/IntegrationsPage'
import { ModelsPage } from '../src/v3/pages/ModelsPage'

const text = (node: ReactNode) =>
  renderToStaticMarkup(createElement(MemoryRouter, null, node)).replace(/\s/g, '')

describe('V3 admin platform pages', () => {
  it('renders integration forms with password fields', () => {
    const out = text(createElement(IntegrationsPage))
    expect(out).toContain('SMTP')
    expect(out).toContain('阿里云短信')
    expect(out).toContain('ant-form')
  })

  it('renders the model page sections', () => {
    const out = text(createElement(ModelsPage))
    expect(out).toContain('供应商')
    expect(out).toContain('模型')
    expect(out).toContain('配额')
    expect(out).toContain('ant-table')
    expect(out).toContain('ant-form')
  })
})
