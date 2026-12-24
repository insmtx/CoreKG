import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { App } from 'antd'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { createGraph, listGraphs } = vi.hoisted(() => ({
  createGraph: vi.fn(async () => ({ public_id: 'g1' })),
  listGraphs: vi.fn(async () => ({ items: [] })),
}))
vi.mock('../src/api/v3/domains/graph', () => ({ createGraph, listGraphs, archiveGraph: vi.fn() }))

import { GraphListPage } from '../src/v3/pages/graph/GraphListPage'
import { useNamespaceStore } from '../src/v3/namespace/store'
import { initTestI18n } from './i18n'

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

beforeAll(async () => {
  await initTestI18n()
})

const roots: Array<ReturnType<typeof createRoot>> = []

beforeEach(() => {
  localStorage.clear()
  useNamespaceStore.setState({ currentId: 'ns1' })
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => {
      root.unmount()
    })
  }
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  createGraph.mockClear()
  listGraphs.mockClear()
})

function LocationProbe() {
  const location = useLocation()
  return createElement('div', { id: 'location' }, `${location.pathname}${location.search}`)
}

async function renderPage() {
  stubMatchMedia()
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: ['/graph'] },
        createElement(
          App,
          null,
          createElement(LocationProbe),
          createElement(GraphListPage),
        ),
      ),
    )
  })
  await act(async () => {})
  return container
}

async function openCreateModal(container: HTMLElement) {
  const openButton = Array.from(container.querySelectorAll('button')).find((button) =>
    button.textContent?.includes('新建知识图谱'),
  )
  expect(openButton).toBeDefined()
  await act(async () => {
    openButton?.click()
  })
  await act(async () => {})
}

describe('GraphListPage', () => {
  it('leaves the create modal confirm button clickable once the modal opens', async () => {
    const container = await renderPage()
    await openCreateModal(container)

    const confirmButton = document.querySelector<HTMLButtonElement>(
      '.ant-modal-footer .ant-btn-primary',
    )
    expect(confirmButton).not.toBeNull()
    expect(confirmButton?.disabled).toBe(false)
    expect(confirmButton?.classList.contains('ant-btn-loading')).toBe(false)
  })

  it('navigates to the new graph detail page after creation', async () => {
    const container = await renderPage()
    await openCreateModal(container)

    const input = document.querySelector<HTMLInputElement>(
      'input[placeholder="例如：供应链图谱"]',
    )
    expect(input).not.toBeNull()
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      setValue?.call(input, '供应链图谱')
      input?.dispatchEvent(new Event('input', { bubbles: true }))
    })

    const confirmButton = document.querySelector<HTMLButtonElement>(
      '.ant-modal-footer .ant-btn-primary',
    )
    await act(async () => {
      confirmButton?.click()
    })
    await act(async () => {})

    expect(createGraph).toHaveBeenCalledWith({
      name: '供应链图谱',
      namespaceId: 'ns1',
    })
    expect(document.querySelector('#location')?.textContent).toBe(
      '/namespaces/ns1/graph/detail?id=g1',
    )
  })
})
