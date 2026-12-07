import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { BootstrapForm } from '../src/v3/pages/BootstrapPage'
import { LoginPage } from '../src/v3/pages/LoginPage'

const html = (node: ReactNode) =>
  renderToStaticMarkup(createElement(MemoryRouter, null, node)).replace(/\s/g, '')

describe('V3 auth pages', () => {
  it('renders the login form with antd controls and a labelled mode switch', () => {
    const out = html(createElement(LoginPage))
    expect(out).toContain('ant-form')
    expect(out).toContain('密码')
    expect(out).toContain('邮箱验证码')
    expect(out).not.toContain('<select')
  })

  it('renders the bootstrap form with labelled inputs', () => {
    const out = html(createElement(BootstrapForm, { onSubmit: () => {}, error: null }))
    expect(out).toContain('组织名称')
    expect(out).toContain('管理员邮箱')
    expect(out).toContain('ant-form')
  })
})
