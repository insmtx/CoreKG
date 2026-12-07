import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { JwtSettingsPage } from '../src/v3/pages/JwtSettingsPage'
import { LoginSettingsPage } from '../src/v3/pages/LoginSettingsPage'

const text = (node: ReactNode) =>
  renderToStaticMarkup(createElement(MemoryRouter, null, node)).replace(/\s/g, '')

describe('V3 admin auth settings', () => {
  it('renders login settings with an antd table and form', () => {
    const out = text(createElement(LoginSettingsPage))
    expect(out).toContain('登录配置')
    expect(out).toContain('ant-table')
    expect(out).toContain('ant-form')
  })

  it('renders JWT settings with an antd table and form', () => {
    const out = text(createElement(JwtSettingsPage))
    expect(out).toContain('JWT')
    expect(out).toContain('ant-table')
    expect(out).toContain('ant-form')
  })
})
