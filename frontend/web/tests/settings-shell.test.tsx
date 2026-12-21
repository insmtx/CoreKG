import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { App } from 'antd'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import i18n from '../src/locales'
import SettingLayout from '../src/pages/settings/layout'
import SettingsSidebar from '../src/pages/settings/SettingsSidebar'
import useLocalStore from '../src/stores/local'
import { LoginGlobalContext } from '../src/utils/useLoginGlobalData/context'
import { initTestI18n } from './i18n'

const loginContextValue = {
  version: { refresh: () => {} },
  admin: { admin: [], adminIds: [] },
  commonInfo: { refresh: () => {} },
  messageNotificationCount: { count: 0, refresh: () => {} },
} as never

beforeAll(async () => {
  await initTestI18n()
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('legacy settings shell', () => {
  it('renders settings navigation inside the shared Pimcore sidebar', () => {
    useLocalStore.setState({
      token: 'token',
      userInfo: { id: 'u1', name: '张三', avatar: '', uinId: 1 },
      uinList: [{ id: 1, role: 'sys_admin', uinName: '张三', companyName: 'CoreKG' } as never],
    })
    const out = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        { initialEntries: ['/settings/profile'] },
        createElement(
          LoginGlobalContext.Provider,
          { value: loginContextValue },
          createElement(
            Routes,
            null,
            createElement(Route, {
              path: '/settings/profile',
              element: createElement(SettingsSidebar),
            }),
          ),
        ),
      ),
    )
    expect(out).toContain('pimcore-sidebar')
    expect(out).toContain('href="/settings/profile"')
  })

  it('translates the settings topbar title', async () => {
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
    useLocalStore.setState({
      token: 'token',
      userInfo: { id: 'u1', name: '张三', avatar: '', uinId: 1 },
      uinList: [{ id: 1, role: 'sys_admin', uinName: '张三', companyName: 'CoreKG' } as never],
    })
    const previousLanguage = i18n.language
    await i18n.changeLanguage('en-US')
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(
          createElement(
            MemoryRouter,
            { initialEntries: ['/settings/profile'] },
            createElement(
              LoginGlobalContext.Provider,
              { value: loginContextValue },
              createElement(
                App,
                null,
                createElement(
                  Routes,
                  null,
                  createElement(Route, {
                    path: '/settings/profile',
                    element: createElement(SettingLayout),
                  }),
                ),
              ),
            ),
          ),
        )
      })
      expect(container.textContent).toContain('System Settings')
    } finally {
      await act(async () => {
        root.unmount()
      })
      await i18n.changeLanguage(previousLanguage)
      vi.unstubAllGlobals()
    }
  })

  it('keeps settings links named and icons hidden when collapsed', async () => {
    useLocalStore.setState({
      token: 'token',
      userInfo: { id: 'u1', name: '张三', avatar: '', uinId: 1 },
      uinList: [{ id: 1, role: 'sys_admin', uinName: '张三', companyName: 'CoreKG' } as never],
    })
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          { initialEntries: ['/settings/profile'] },
          createElement(
            LoginGlobalContext.Provider,
            { value: loginContextValue },
            createElement(SettingsSidebar),
          ),
        ),
      )
    })
    const collapseButton = container.querySelector('button[aria-label="折叠侧栏"]')
    expect(collapseButton).not.toBeNull()
    await act(async () => {
      collapseButton!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(container.querySelector('.pimcore-sidebar.is-collapsed')).not.toBeNull()
    const link = container.querySelector('a[href="/settings/profile"]')
    expect(link?.getAttribute('aria-label')).toBe('个人资料')
    expect(
      link?.querySelector('.pimcore-nav-item-icon')?.getAttribute('aria-hidden'),
    ).toBe('true')
    await act(async () => {
      root.unmount()
    })
  })
})
