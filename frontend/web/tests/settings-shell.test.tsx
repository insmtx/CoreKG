import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import SettingsSidebar from '../src/pages/settings/SettingsSidebar'
import useLocalStore from '../src/stores/local'
import { LoginGlobalContext } from '../src/utils/useLoginGlobalData/context'
import { initTestI18n } from './i18n'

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
          {
            value: {
              version: { refresh: () => {} },
              admin: { admin: [], adminIds: [] },
              commonInfo: { refresh: () => {} },
              messageNotificationCount: { count: 0, refresh: () => {} },
            } as never,
          },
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
})
