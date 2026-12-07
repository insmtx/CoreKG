import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, classifyLoadFailure, getToken, setToken } from '../src/v3/api'
import { BootstrapPage } from '../src/v3/pages/BootstrapPage'
import { IntegrationsPage } from '../src/v3/pages/IntegrationsPage'
import { JwtSettingsPage } from '../src/v3/pages/JwtSettingsPage'
import { LoginSettingsPage } from '../src/v3/pages/LoginSettingsPage'
import { ModelsPage } from '../src/v3/pages/ModelsPage'

const markup = (node: ReactNode) =>
  renderToStaticMarkup(createElement(MemoryRouter, null, node))

const unnamedInputs = (html: string) =>
  (html.match(/<input[^>]*>/g) ?? []).filter(
    (tag) =>
      !tag.includes('aria-label=') &&
      !tag.includes('type="checkbox"') &&
      !tag.includes('type="radio"'),
  )

function stubMatchMedia() {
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
}

function fakeResponse(status: number, message: string) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => ({ message }),
  }
}

async function renderAsync(node: ReactNode) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  await act(async () => {
    root.render(createElement(MemoryRouter, null, node))
  })
  await act(async () => {})
  return container
}

const textOf = (container: HTMLElement) => (container.textContent ?? '').replace(/\s/g, '')

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('V3 admin behavior', () => {
  it('gives every input an accessible name', () => {
    for (const page of [
      createElement(LoginSettingsPage),
      createElement(JwtSettingsPage),
      createElement(IntegrationsPage),
      createElement(ModelsPage),
    ]) {
      expect(unnamedInputs(markup(page))).toEqual([])
    }
  })

  it('shows a failed load as an error with retry, not as an empty list', async () => {
    stubMatchMedia()
    vi.stubGlobal('fetch', vi.fn(async () => fakeResponse(500, '网关超时')))
    const container = await renderAsync(createElement(LoginSettingsPage))
    expect(textOf(container)).toContain('网关超时')
    expect(textOf(container)).toContain('重试')
    expect(textOf(container)).not.toContain('还没有登录配置')
  })

  it('clears the session and leaves the page on 401', async () => {
    stubMatchMedia()
    vi.stubGlobal('fetch', vi.fn(async () => fakeResponse(401, '登录已过期')))
    setToken('expired-token')
    const container = await renderAsync(createElement(LoginSettingsPage))
    expect(getToken()).toBeNull()
    expect(textOf(container)).not.toContain('加载失败')
  })

  it('classifies unauthorized, forbidden and other load failures', () => {
    expect(classifyLoadFailure(new Error('网络断了'))).toEqual({
      kind: 'error',
      message: '加载失败',
    })
    expect(classifyLoadFailure(new ApiError(401, 'unauthorized', '登录已过期'))).toEqual({
      kind: 'unauthorized',
    })
    expect(classifyLoadFailure(new ApiError(403, 'forbidden', '无权限'))).toEqual({
      kind: 'forbidden',
    })
    expect(classifyLoadFailure(new ApiError(500, 'error', '网关超时'))).toEqual({
      kind: 'error',
      message: '网关超时',
    })
  })

  it('offers retry when the bootstrap status check fails', async () => {
    stubMatchMedia()
    vi.stubGlobal('fetch', vi.fn(async () => fakeResponse(502, '服务不可用')))
    const container = await renderAsync(createElement(BootstrapPage))
    expect(textOf(container)).toContain('重试')
    expect(textOf(container)).not.toContain('管理员邮箱')
  })
})
