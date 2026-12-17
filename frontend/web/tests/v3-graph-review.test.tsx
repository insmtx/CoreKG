import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from 'antd'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const candidates = [
  {
    public_id: 'c1',
    target_type: 'entity',
    payload: { name: 'Alice' },
    confidence: 0.8,
    evidence: [{ public_id: 'ev1', content: 'Alice works at Acme', page: 2, document_id: 'doc1' }],
    status: 'proposed',
  },
  {
    public_id: 'c2',
    target_type: 'relation',
    payload: { subject_name: 'Alice', type_id: 10, object_name: 'Acme' },
    confidence: 0.7,
    evidence: [{ public_id: 'ev2', content: 'Alice joined Acme', page: 3, document_id: 'doc1' }],
    status: 'proposed',
  },
]

const { listReviews, approveReview, rejectReview, batchPublish } = vi.hoisted(() => ({
  listReviews: vi.fn(async () => ({ items: candidates })),
  approveReview: vi.fn(async () => ({ decision: 'published', target_public_id: 'ent1', reason: '' })),
  rejectReview: vi.fn(async () => ({ decision: 'rejected' })),
  batchPublish: vi.fn(async () => ({ items: [] })),
}))
vi.mock('../src/api/v3/domains/graph', () => ({
  listReviews,
  approveReview,
  rejectReview,
  batchPublish,
  listGraphDocuments: vi.fn(async () => ({ items: [] })),
  listExtractions: vi.fn(async () => ({ items: [] })),
  triggerExtraction: vi.fn(async () => ({ items: [] })),
  uploadGraphDocument: vi.fn(),
}))

import { ReviewPanel } from '../src/v3/pages/graph/ReviewPanel'
import { initTestI18n } from './i18n'

beforeAll(async () => {
  await initTestI18n()
})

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
  listReviews.mockClear()
  approveReview.mockClear()
  rejectReview.mockClear()
  batchPublish.mockClear()
})

describe('ReviewPanel', () => {
  it('renders evidence snippets and supports J/A/R shortcuts', async () => {
    stubMatchMedia()
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    await act(async () => {
      root.render(
        createElement(
          App,
          null,
          createElement(ReviewPanel, {
            graphId: 'g1',
            namespaceId: 's1',
            edges: [{ edge_id: 10, name: 'EMPLOYED_BY', source_tag_id: null, target_tag_id: null }],
            active: true,
          }),
        ),
      )
    })
    await act(async () => {
      await Promise.resolve()
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(container.textContent).toContain('Alice works at Acme')
    expect(container.textContent).toContain('Alice → EMPLOYED_BY → Acme')
    expect(listReviews).toHaveBeenCalledWith('g1', { limit: 100 })

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j' }))
    })
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
      await Promise.resolve()
    })
    expect(approveReview).toHaveBeenCalledWith('c2', 'approved in review panel')

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j' }))
    })
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'r' }))
      await Promise.resolve()
    })
    expect(rejectReview).toHaveBeenCalled()
    await act(async () => {
      root.unmount()
    })
  }, 15000)
})
