import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { App } from 'antd'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpError } from '../src/api/v3/client'

const factA = {
  public_id: 'fct1',
  subject: 'ent1',
  predicate: 'age',
  value: { type: 'number', value: 42 },
  valid_from: '2026-01-01T00:00:00.000Z',
  valid_to: null,
  recorded_at: '2026-01-01T00:00:00.000Z',
  visibility: 'space',
  status: 'published',
  version: 1,
  confidence: null,
}
const factB = { ...factA, public_id: 'fct2', value: { type: 'number', value: 43 } }

const center = {
  fact_pairs: [
    {
      subject: 'ent1',
      predicate: 'age',
      overlap_from: '2026-01-01T00:00:00.000Z',
      overlap_to: null,
      existing: factA,
      conflicting: factB,
    },
  ],
  relation_pairs: [],
  evidence: [],
  records: [],
}

const api = vi.hoisted(() => ({
  listGraphConflicts: vi.fn(),
  resolveGraphConflict: vi.fn(),
}))
vi.mock('../src/api/v3/domains/graph', () => api)

import { ConflictCenterPage } from '../src/v3/pages/graph/ConflictCenterPage'
import { initTestI18n } from './i18n'

beforeAll(async () => {
  await initTestI18n()
})

const roots: Array<ReturnType<typeof createRoot>> = []

async function act(fn: () => Promise<void> | void) {
  const { act: reactAct } = await import('react')
  await reactAct(async () => {
    await fn()
  })
}

async function flush() {
  for (let index = 0; index < 6; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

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
        { initialEntries: ['/namespaces/s1/graph/conflicts?id=g1'] },
        createElement(
          App,
          null,
          createElement(
            Routes,
            null,
            createElement(Route, {
              path: '/namespaces/:id/graph/conflicts',
              element: createElement(ConflictCenterPage),
            }),
          ),
        ),
      ),
    )
  })
  await flush()
  return container
}

async function click(element: Element) {
  await act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await flush()
}

function buttonByText(root: ParentNode, text: string): HTMLButtonElement | undefined {
  const target = text.replace(/\s+/g, '')
  return Array.from(root.querySelectorAll('button')).find(
    (button) => button.textContent?.replace(/\s+/g, '') === target,
  )
}

function modal(): HTMLElement {
  const element = document.body.querySelector<HTMLElement>('.ant-modal')
  expect(element).not.toBeNull()
  return element!
}

beforeEach(() => {
  api.listGraphConflicts.mockResolvedValue(center)
  api.resolveGraphConflict.mockResolvedValue({
    action: 'keep_a',
    applied: true,
    facts: [
      { public_id: 'fct1', status: 'published', version: 1 },
      { public_id: 'fct2', status: 'deprecated', version: 2 },
    ],
  })
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount())
  }
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  vi.clearAllMocks()
})

describe('ConflictCenterPage', () => {
  it('lists fact pairs and resolves keep_a, then reloads the center', async () => {
    const container = await renderPage()
    expect(api.listGraphConflicts).toHaveBeenCalledWith('g1')
    expect(container.textContent).toContain('age')
    await click(buttonByText(container, '处理')!)
    await click(buttonByText(modal(), '处理')!)
    expect(api.resolveGraphConflict).toHaveBeenCalledWith('g1', {
      fact_a: 'fct1',
      fact_b: 'fct2',
      action: 'keep_a',
    })
    expect(api.listGraphConflicts.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('reports a state-idempotent replay without applying again', async () => {
    api.resolveGraphConflict.mockResolvedValue({ action: 'keep_a', applied: false, facts: [] })
    const container = await renderPage()
    await click(buttonByText(container, '处理')!)
    await click(buttonByText(modal(), '处理')!)
    expect(document.body.textContent).toContain('未重复处理')
  })

  it('surfaces a persistent notice and reloads when the conflict state changed', async () => {
    api.resolveGraphConflict.mockRejectedValue(new HttpError(409, 'conflict_state', 'state changed'))
    const container = await renderPage()
    await click(buttonByText(container, '处理')!)
    await click(buttonByText(modal(), '处理')!)
    expect(container.textContent).toContain('冲突状态已变化')
    expect(api.listGraphConflicts.mock.calls.length).toBeGreaterThanOrEqual(2)
  })
})
