import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { App } from 'antd'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const { importTemplate, listEdges, listTags, recognizeGraphEntityTypes } = vi.hoisted(() => ({
  importTemplate: vi.fn(async () => ({ version: 2 })),
  listEdges: vi.fn(async () => ({ version: 1, items: [] })),
  listTags: vi.fn(async () => ({
    version: 1,
    items: [{ tag_id: 1, tag_name: 'Material', description: '材料', properties: [] }],
  })),
  recognizeGraphEntityTypes: vi.fn(async () => ({
    items: [
      { name: 'Material', description: '材料', properties: [] },
      { name: 'Process', description: '工艺', properties: [] },
    ],
  })),
}))

vi.mock('../src/api/v3/domains/graph', () => ({
  createEdge: vi.fn(),
  createTag: vi.fn(),
  deleteEdge: vi.fn(),
  deleteTag: vi.fn(),
  getGraph: vi.fn(async () => ({
    public_id: 'g1',
    name: '材料图谱',
    description: '',
    status: 'active',
    namespace_id: 's1',
    ontology: { public_id: 'o1', version: 1 },
    created_at: '',
    updated_at: '',
  })),
  importTemplate,
  listEdges,
  listTags,
  recognizeGraphEntityTypes,
  updateEdge: vi.fn(),
  updateGraph: vi.fn(),
  updateTag: vi.fn(),
}))

import { GraphEditPage } from '../src/v3/pages/graph/GraphEditPage'
import { initTestI18n } from './i18n'

function stubMatchMedia() {
  const getComputedStyle = window.getComputedStyle.bind(window)
  vi.stubGlobal('getComputedStyle', (element: Element) => getComputedStyle(element))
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

let roots: Array<{ unmount: () => void }> = []

afterEach(async () => {
  await act(async () => {
    for (const root of roots) root.unmount()
  })
  roots = []
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  importTemplate.mockClear()
  recognizeGraphEntityTypes.mockClear()
})

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
}

async function waitFor<T>(check: () => T | null | undefined | false): Promise<T> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const value = check()
    if (value) return value
    await settle()
  }
  throw new Error(`condition not met: ${check.name}`)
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
        { initialEntries: ['/graph/edit?id=g1'] },
        createElement(App, null, createElement(GraphEditPage)),
      ),
    )
  })
  await waitFor(() => buttonByText('快捷识别'))
  return container
}

function buttonByText(text: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll('button')).find((button) =>
    button.textContent?.includes(text),
  )
}

async function fillAndRecognize(text: string) {
  const open = await waitFor(() => buttonByText('快捷识别'))
  await act(async () => {
    open.click()
  })
  const textarea = await waitFor(() =>
    document.querySelector<HTMLTextAreaElement>('.ant-modal textarea'),
  )
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  await act(async () => {
    setValue?.call(textarea, text)
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const start = await waitFor(() => buttonByText('开始识别'))
  await act(async () => {
    start.click()
  })
}

async function recognize(container: HTMLElement) {
  await fillAndRecognize('Material 材料\nProcess 工艺')
  await waitFor(() => buttonByText('批量创建'))
  return container
}

describe('GraphEditPage smart recognition', () => {
  it('recognizes entity types, skips existing names and imports the rest', async () => {
    const container = await renderPage()
    await recognize(container)

    expect(recognizeGraphEntityTypes).toHaveBeenCalledWith('Material 材料\nProcess 工艺', 's1')
    const rows = Array.from(document.querySelectorAll('.ant-modal tbody tr'))
    const rowValue = (row: Element) =>
      Array.from(row.querySelectorAll<HTMLInputElement>('input')).find(
        (input) => input.type !== 'checkbox',
      )?.value
    const materialRow = rows.find((row) => rowValue(row) === 'Material')
    const processRow = rows.find((row) => rowValue(row) === 'Process')
    expect(materialRow?.textContent).toContain('已存在')
    const materialCheck = materialRow?.querySelector<HTMLInputElement>('input[type="checkbox"]')
    const processCheck = processRow?.querySelector<HTMLInputElement>('input[type="checkbox"]')
    expect(materialCheck?.checked).toBe(false)
    expect(materialCheck?.disabled).toBe(true)
    expect(processCheck?.checked).toBe(true)

    const submit = buttonByText('批量创建')
    expect(submit).toBeDefined()
    await act(async () => {
      submit?.click()
    })
    await settle()

    expect(importTemplate).toHaveBeenCalledWith('g1', {
      tags: [{ name: 'Process', description: '工艺', properties: [] }],
      edges: [],
    })
  }, 15000)

  it('shows an error and does not import when recognition fails', async () => {
    recognizeGraphEntityTypes.mockRejectedValueOnce(new Error('model_gateway_not_ready'))
    await renderPage()
    await fillAndRecognize('Material 材料')
    await waitFor(() => document.body.textContent?.includes('model_gateway_not_ready'))

    expect(importTemplate).not.toHaveBeenCalled()
  }, 15000)
})
