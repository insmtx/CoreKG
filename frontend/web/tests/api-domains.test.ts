import { afterEach, describe, expect, it, vi } from 'vitest'
import { getTagTree, setDocumentTags, updateTagGroup } from '../src/api/v3/domains/tags'
import {
  bulkCreateLexicon,
  listLexicon,
  previewLexiconImport,
  previewLexiconImportFile,
} from '../src/api/v3/domains/lexicon'
import { listDocuments } from '../src/api/v3/domains/documents'
import { importQaPairs, updateQaPair } from '../src/api/v3/domains/qa'
import { listExcelSheets } from '../src/api/v3/domains/excel-v3'
import {
  activateWorkflow,
  createWorkflowVersion,
  listPipelineRuns,
  listWorkflows,
} from '../src/api/v3/domains/workflows'
import { queryRetrieval } from '../src/api/v3/domains/retrieval'
import { listChatSessions } from '../src/api/v3/domains/chat-v3'

const calls: Array<{ url: string; init: RequestInit }> = []

function stubFetch(body: unknown = {}) {
  calls.length = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), init })
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('v3 typed API domains', () => {
  it('builds tag URLs and bodies from the contracts', async () => {
    stubFetch({ groups: [] })
    await getTagTree('ns1')
    expect(calls[0]?.url).toBe('/v3/tags/tree?namespace_id=ns1')
    expect(calls[0]?.init.method).toBe('GET')

    stubFetch({})
    await updateTagGroup('ns1', 'g1', '新名称')
    expect(calls[0]?.url).toBe('/v3/tag-groups/g1')
    expect(calls[0]?.init.method).toBe('PATCH')
    expect(calls[0]?.init.body).toBe(JSON.stringify({ namespace_id: 'ns1', name: '新名称' }))

    stubFetch({ tag_ids: ['t1'] })
    await setDocumentTags('doc1', ['t1'])
    expect(calls[0]?.url).toBe('/v3/documents/doc1/tags')
    expect(calls[0]?.init.method).toBe('PUT')
    expect(calls[0]?.init.body).toBe(JSON.stringify({ tag_ids: ['t1'] }))
  })

  it('builds lexicon, document, retrieval and workflow requests', async () => {
    stubFetch({ items: [], total: 0 })
    await listLexicon('synonyms', 'ns1', { word: '税', limit: 10, offset: 0 })
    expect(calls[0]?.url).toBe('/v3/lexicon/synonyms?namespace_id=ns1&word=%E7%A8%8E&limit=10&offset=0')

    stubFetch({ items: [], next_cursor: null })
    await listDocuments('ns1', { q: '合同', parent_id: 'n1', limit: 20 })
    expect(calls[0]?.url).toBe(
      '/v3/documents?namespace_id=ns1&q=%E5%90%88%E5%90%8C&parent_id=n1&limit=20',
    )

    stubFetch({ mode: 'fast', degraded: [], took_ms: 1, trace_id: 't', items: [] })
    await queryRetrieval({ namespace_ids: ['ns1'], query: 'x', top_k: 5 })
    expect(calls[0]?.url).toBe('/v3/retrieval/query')
    expect(calls[0]?.init.method).toBe('POST')
    expect(calls[0]?.init.body).toBe(
      JSON.stringify({ namespace_ids: ['ns1'], query: 'x', top_k: 5 }),
    )

    stubFetch({ items: [] })
    await listWorkflows('ns1')
    expect(calls[0]?.url).toBe('/v3/processing-profiles?namespace_id=ns1')

    stubFetch({})
    const stages = [
      { kind: 'parser' as const, plugin: 'parser-router@1.0.0', config: { chain: ['plaintext'] } },
    ]
    await createWorkflowVersion('ns1', 'pf1', stages)
    expect(calls[0]?.url).toBe('/v3/processing-profiles/pf1')
    expect(calls[0]?.init.method).toBe('PUT')
    expect(calls[0]?.init.body).toBe(JSON.stringify({ namespace_id: 'ns1', stages }))

    stubFetch({})
    await activateWorkflow('ns1', 'pf1')
    expect(calls[0]?.url).toBe('/v3/processing-profiles/pf1/activate')
    expect(calls[0]?.init.method).toBe('POST')

    stubFetch({ items: [], total: 0, offset: 0, limit: 20 })
    await listPipelineRuns('ns1', { status: 'failed', limit: 10, offset: 0 })
    expect(calls[0]?.url).toBe(
      '/v3/pipeline-runs?namespace_id=ns1&status=failed&limit=10&offset=0',
    )
  })

  it('previews and bulk creates lexicon imports', async () => {
    stubFetch({ items: [], total: 0 })
    await previewLexiconImport({ namespace_id: 'ns1', text: '税: 税收' })
    expect(calls[0]?.url).toBe('/v3/lexicon/synonyms/import/preview')
    expect(calls[0]?.init.method).toBe('POST')
    expect(calls[0]?.init.body).toBe(
      JSON.stringify({ namespace_id: 'ns1', text: '税: 税收' }),
    )

    stubFetch({ items: [], total: 0 })
    const file = new File(['税: 税收'], 'lexicon.csv', { type: 'text/csv' })
    await previewLexiconImportFile('ns1', file)
    expect(calls[0]?.url).toBe('/v3/lexicon/synonyms/import/preview')
    expect(calls[0]?.init.method).toBe('POST')
    const form = calls[0]?.init.body
    expect(form).toBeInstanceOf(FormData)
    expect((form as FormData).get('namespace_id')).toBe('ns1')
    expect(((form as FormData).get('file') as File).name).toBe('lexicon.csv')
    const headers = calls[0]?.init.headers as Record<string, string>
    expect(headers['Content-Type']).toBeUndefined()

    stubFetch({ created: 2 })
    await bulkCreateLexicon('synonyms', {
      namespace_id: 'ns1',
      items: [{ word: '税', child_words: ['税收'] }],
    })
    expect(calls[0]?.url).toBe('/v3/lexicon/synonyms/bulk')
    expect(calls[0]?.init.method).toBe('POST')
    expect(calls[0]?.init.body).toBe(
      JSON.stringify({
        namespace_id: 'ns1',
        items: [{ word: '税', child_words: ['税收'] }],
      }),
    )
  })

  it('uploads QA import as multipart with namespace_id field', async () => {
    stubFetch({ items: [], total: 0 })
    const file = new File(['question,answer\nq,a'], 'qa.csv', { type: 'text/csv' })
    await importQaPairs('ns1', file)
    expect(calls[0]?.url).toBe('/v3/qa-pairs/import')
    expect(calls[0]?.init.method).toBe('POST')
    const form = calls[0]?.init.body
    expect(form).toBeInstanceOf(FormData)
    expect((form as FormData).get('namespace_id')).toBe('ns1')
    expect(((form as FormData).get('file') as File).name).toBe('qa.csv')
    const headers = calls[0]?.init.headers as Record<string, string>
    expect(headers['Content-Type']).toBeUndefined()

    stubFetch({})
    await updateQaPair('ns1', 'qa1', { question: 'q2' })
    expect(calls[0]?.init.body).toBe(JSON.stringify({ namespace_id: 'ns1', question: 'q2' }))
  })

  it('queries excel by namespace and chats with namespace filter', async () => {
    stubFetch({ items: [] })
    await listExcelSheets({ namespaceId: 'ns1' })
    expect(calls[0]?.url).toBe('/v3/excel/sheets?namespace_id=ns1')

    stubFetch({ items: [] })
    await listExcelSheets({ documentId: 'doc1' })
    expect(calls[0]?.url).toBe('/v3/excel/sheets?document_id=doc1')

    stubFetch({ items: [], next_cursor: null })
    await listChatSessions({ namespace_id: 'ns1', limit: 50 })
    expect(calls[0]?.url).toBe('/v3/chat/sessions?namespace_id=ns1&limit=50')
  })
})
