import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { App } from 'antd'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { createGraph, listGraphs } = vi.hoisted(() => ({
  createGraph: vi.fn(async () => ({ public_id: 'g1' })),
  listGraphs: vi.fn(async () => ({ items: [] })),
}))
vi.mock('../src/api/v3/domains/graph', () => ({ createGraph, listGraphs, archiveGraph: vi.fn() }))

import { GraphListPage } from '../src/v3/pages/graph/GraphListPage'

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

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  createGraph.mockClear()
  listGraphs.mockClear()
})

describe('GraphListPage', () => {
  it('leaves the create modal confirm button clickable once the modal opens', async () => {
    stubMatchMedia()
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(App, null, createElement(GraphListPage)),
        ),
      )
    })
    await act(async () => {})

    const openButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('新建知识图谱'),
    )
    expect(openButton).toBeDefined()
    await act(async () => {
      openButton?.click()
    })
    await act(async () => {})

    const confirmButton = document.querySelector<HTMLButtonElement>(
      '.ant-modal-footer .ant-btn-primary',
    )
    expect(confirmButton).not.toBeNull()
    expect(confirmButton?.disabled).toBe(false)
    expect(confirmButton?.classList.contains('ant-btn-loading')).toBe(false)
  })
})
