import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { RetrievalItemResponse } from '@corekg/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SearchResultContent } from '../src/v3/components/SearchResultContent'

const roots: Array<ReturnType<typeof createRoot>> = []
const originalCreateObjectURL = URL.createObjectURL
const originalRevokeObjectURL = URL.revokeObjectURL

async function act(fn: () => Promise<void> | void) {
  const { act: reactAct } = await import('react')
  await reactAct(async () => {
    await fn()
  })
}

async function flush() {
  for (let index = 0; index < 4; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

async function renderItem(item: RetrievalItemResponse) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  await act(async () => {
    root.render(createElement(SearchResultContent, { item }))
  })
  await flush()
  return container
}

function item(overrides: Partial<RetrievalItemResponse> = {}): RetrievalItemResponse {
  return {
    kind: 'passage',
    passage_public_id: 'p1',
    document_public_id: 'doc1',
    document_version_public_id: 'v1',
    namespace_id: 'ns1',
    content: 'fallback text',
    content_type: 'mixed',
    heading_path: [],
    page_start: 1,
    page_end: 1,
    scores: { recall: 1, rerank: 1, final: 1 },
    evidence: [],
    ...overrides,
  }
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      }),
    ),
  )
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => 'blob:test-asset'),
  })
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: vi.fn(),
  })
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount())
  }
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: originalCreateObjectURL,
  })
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: originalRevokeObjectURL,
  })
})

describe('SearchResultContent', () => {
  it('renders fallback text when no structured blocks exist', async () => {
    const container = await renderItem(item())
    expect(container.textContent).toContain('fallback text')
    expect(container.querySelector('table')).toBeNull()
  })

  it('renders tables and authenticated figure images from content_blocks', async () => {
    const container = await renderItem(
      item({
        content_blocks: [
          {
            block_id: 'b1',
            type: 'heading',
            page: 1,
            bbox: null,
            text: '附件1：',
          },
          {
            block_id: 'b2',
            type: 'table',
            page: 1,
            bbox: null,
            table: {
              header_rows: 1,
              cells: [
                ['名称', '数量'],
                ['天车', '1'],
              ],
            },
          },
          {
            block_id: 'b5',
            type: 'figure',
            page: 2,
            bbox: null,
            figure: {
              caption: '示意图说明',
              image_url: '/v3/documents/doc1/versions/1/blocks/b5/asset',
            },
          },
        ],
      }),
    )
    expect(container.textContent).toContain('附件1：')
    const headers = Array.from(container.querySelectorAll('th')).map((node) => node.textContent)
    expect(headers).toEqual(['名称', '数量'])
    const cells = Array.from(container.querySelectorAll('td')).map((node) => node.textContent)
    expect(cells).toEqual(['天车', '1'])
    expect(container.textContent).toContain('示意图说明')
    const image = container.querySelector('img')
    expect(image?.getAttribute('alt')).toBe('示意图说明')
    expect(image?.getAttribute('src')).toBe('blob:test-asset')
    const fetchMock = vi.mocked(fetch)
    expect(fetchMock).toHaveBeenCalledWith(
      '/v3/documents/doc1/versions/1/blocks/b5/asset',
      expect.objectContaining({ headers: expect.any(Object) }),
    )
  })
})
