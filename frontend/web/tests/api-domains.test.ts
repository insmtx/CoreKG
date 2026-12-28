import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  bulkCreateTags,
  getTagTree,
  previewTagImport,
  previewTagImportFile,
  setDocumentTags,
  updateTagGroup,
} from '../src/api/v3/domains/tags'
import {
  bulkCreateLexicon,
  listLexicon,
  previewLexiconImport,
  previewLexiconImportFile,
} from '../src/api/v3/domains/lexicon'
import { listDocuments } from '../src/api/v3/domains/documents'
import {
  importQaPairs,
  previewQaImport,
  previewQaImportFile,
  updateQaPair,
} from '../src/api/v3/domains/qa'
import {
  bulkImportGraph,
  deleteObject,
  editCandidate,
  getObjectHistory,
  listExtractionCandidates,
  listExtractions,
  listPublishRecords,
  listReviews,
  previewGraphImport,
  previewGraphImportFile,
  restorePublishRecord,
  retryExtraction,
  triggerExtraction,
  updateGraph,
} from '../src/api/v3/domains/graph'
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
    await queryRetrieval({ namespace_id: 'ns1', query: 'x', top_k: 5 })
    expect(calls[0]?.url).toBe('/v3/retrieval/query')
    expect(calls[0]?.init.method).toBe('POST')
    expect(calls[0]?.init.body).toBe(
      JSON.stringify({ namespace_id: 'ns1', query: 'x', top_k: 5 }),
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
    await createWorkflowVersion('ns1', 'pf1', stages, 'document_parsing')
    expect(calls[0]?.init.body).toBe(
      JSON.stringify({ namespace_id: 'ns1', stages, purpose: 'document_parsing' }),
    )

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

  it('previews and bulk creates lexicon imports for synonyms and terms', async () => {
    stubFetch({ items: [], total: 0 })
    await previewLexiconImport('synonyms', { namespace_id: 'ns1', text: '税: 税收' })
    expect(calls[0]?.url).toBe('/v3/lexicon/synonyms/import/preview')
    expect(calls[0]?.init.method).toBe('POST')
    expect(calls[0]?.init.body).toBe(
      JSON.stringify({ namespace_id: 'ns1', text: '税: 税收' }),
    )

    stubFetch({ items: [], total: 0 })
    await previewLexiconImport('terms', { namespace_id: 'ns1', text: '增值税: 流转税' })
    expect(calls[0]?.url).toBe('/v3/lexicon/terms/import/preview')
    expect(calls[0]?.init.method).toBe('POST')
    expect(calls[0]?.init.body).toBe(
      JSON.stringify({ namespace_id: 'ns1', text: '增值税: 流转税' }),
    )

    stubFetch({ items: [], total: 0 })
    const file = new File(['税: 税收'], 'lexicon.csv', { type: 'text/csv' })
    await previewLexiconImportFile('synonyms', 'ns1', file)
    expect(calls[0]?.url).toBe('/v3/lexicon/synonyms/import/preview')
    expect(calls[0]?.init.method).toBe('POST')
    const form = calls[0]?.init.body
    expect(form).toBeInstanceOf(FormData)
    expect((form as FormData).get('namespace_id')).toBe('ns1')
    expect(((form as FormData).get('file') as File).name).toBe('lexicon.csv')
    const headers = calls[0]?.init.headers as Record<string, string>
    expect(headers['Content-Type']).toBeUndefined()

    stubFetch({ items: [], total: 0 })
    await previewLexiconImportFile('terms', 'ns1', file)
    expect(calls[0]?.url).toBe('/v3/lexicon/terms/import/preview')
    const termForm = calls[0]?.init.body as FormData
    expect(termForm.get('namespace_id')).toBe('ns1')
    expect((termForm.get('file') as File).name).toBe('lexicon.csv')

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

    stubFetch({ created: 1 })
    await bulkCreateLexicon('terms', {
      namespace_id: 'ns1',
      items: [{ word: '增值税', description: '流转税' }],
    })
    expect(calls[0]?.url).toBe('/v3/lexicon/terms/bulk')
    expect(calls[0]?.init.method).toBe('POST')
    expect(calls[0]?.init.body).toBe(
      JSON.stringify({
        namespace_id: 'ns1',
        items: [{ word: '增值税', description: '流转税' }],
      }),
    )
  })

  it('previews and bulk creates tag imports', async () => {
    stubFetch({ items: [], total: 0 })
    await previewTagImport({ namespace_id: 'ns1', text: '分类: 标签' })
    expect(calls[0]?.url).toBe('/v3/tags/import/preview')
    expect(calls[0]?.init.method).toBe('POST')
    expect(calls[0]?.init.body).toBe(
      JSON.stringify({ namespace_id: 'ns1', text: '分类: 标签' }),
    )

    stubFetch({ items: [], total: 0 })
    const file = new File(['分类,标签'], 'tags.csv', { type: 'text/csv' })
    await previewTagImportFile('ns1', file)
    expect(calls[0]?.url).toBe('/v3/tags/import/preview')
    expect(calls[0]?.init.method).toBe('POST')
    const form = calls[0]?.init.body
    expect(form).toBeInstanceOf(FormData)
    expect((form as FormData).get('namespace_id')).toBe('ns1')
    expect(((form as FormData).get('file') as File).name).toBe('tags.csv')
    const headers = calls[0]?.init.headers as Record<string, string>
    expect(headers['Content-Type']).toBeUndefined()

    stubFetch({ created: 1 })
    await bulkCreateTags({
      namespace_id: 'ns1',
      items: [{ group: '分类', name: '标签' }],
    })
    expect(calls[0]?.url).toBe('/v3/tags/bulk')
    expect(calls[0]?.init.method).toBe('POST')
    expect(calls[0]?.init.body).toBe(
      JSON.stringify({
        namespace_id: 'ns1',
        items: [{ group: '分类', name: '标签' }],
      }),
    )
  })

  it('previews QA smart imports as JSON and multipart', async () => {
    stubFetch({ items: [], total: 0 })
    await previewQaImport({ namespace_id: 'ns1', text: '问: 答' })
    expect(calls[0]?.url).toBe('/v3/qa-pairs/import/preview')
    expect(calls[0]?.init.method).toBe('POST')
    expect(calls[0]?.init.body).toBe(
      JSON.stringify({ namespace_id: 'ns1', text: '问: 答' }),
    )

    stubFetch({ items: [], total: 0 })
    const file = new File(['question,answer\nq,a'], 'qa.csv', { type: 'text/csv' })
    await previewQaImportFile('ns1', file)
    expect(calls[0]?.url).toBe('/v3/qa-pairs/import/preview')
    expect(calls[0]?.init.method).toBe('POST')
    const form = calls[0]?.init.body
    expect(form).toBeInstanceOf(FormData)
    expect((form as FormData).get('namespace_id')).toBe('ns1')
    expect(((form as FormData).get('file') as File).name).toBe('qa.csv')
    const headers = calls[0]?.init.headers as Record<string, string>
    expect(headers['Content-Type']).toBeUndefined()
  })

  it('previews and bulk imports graph triples', async () => {
    stubFetch({ items: [], total: 0 })
    await previewGraphImport('g/1', 'a\tA\trel\tb\tB')
    expect(calls[0]?.url).toBe('/v3/graphs/g%2F1/import/preview')
    expect(calls[0]?.init.method).toBe('POST')
    expect(calls[0]?.init.body).toBe(JSON.stringify({ text: 'a\tA\trel\tb\tB' }))

    stubFetch({ items: [], total: 0 })
    const file = new File(['a\tA\trel\tb\tB'], 'graph.csv', { type: 'text/csv' })
    await previewGraphImportFile('g1', file)
    expect(calls[0]?.url).toBe('/v3/graphs/g1/import/preview')
    expect(calls[0]?.init.method).toBe('POST')
    const form = calls[0]?.init.body
    expect(form).toBeInstanceOf(FormData)
    expect(form instanceof FormData && form.get('namespace_id')).toBeFalsy()
    expect(((form as FormData).get('file') as File).name).toBe('graph.csv')
    const headers = calls[0]?.init.headers as Record<string, string>
    expect(headers['Content-Type']).toBeUndefined()

    const items = [
      {
        subject: 'a',
        subject_class: 'A',
        relation: 'rel',
        object: 'b',
        object_class: 'B',
      },
    ]
    stubFetch({ created: 1, node_ids: ['n1', 'n2'] })
    await bulkImportGraph('g1', items)
    expect(calls[0]?.url).toBe('/v3/graphs/g1/import/bulk')
    expect(calls[0]?.init.method).toBe('POST')
    expect(calls[0]?.init.body).toBe(JSON.stringify({ items }))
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

  it('builds stage-2 extraction, review and publish-record requests', async () => {
    stubFetch({ items: [] })
    await triggerExtraction('g1', { document_ids: ['doc1'], max_input_chars: 12000 })
    expect(calls[0]?.url).toBe('/v3/graphs/g1/extractions')
    expect(calls[0]?.init.method).toBe('POST')
    expect(calls[0]?.init.body).toBe(JSON.stringify({ document_ids: ['doc1'], max_input_chars: 12000 }))

    stubFetch({ items: [], next_cursor: null })
    await listExtractions('g1', { limit: 20 })
    expect(calls[0]?.url).toBe('/v3/graphs/g1/extractions?limit=20')

    stubFetch({})
    await retryExtraction('run1')
    expect(calls[0]?.url).toBe('/v3/extractions/run1/retry')
    expect(calls[0]?.init.method).toBe('POST')

    // Boolean filters serialize as true/false (toQuery), not dropped.
    stubFetch({ items: [], next_cursor: null })
    await listExtractionCandidates('run1', { status: 'proposed', has_validation_errors: true, limit: 50 })
    expect(calls[0]?.url).toBe('/v3/extractions/run1/candidates?status=proposed&has_validation_errors=true&limit=50')

    stubFetch({ items: [], next_cursor: null })
    await listReviews('g1', { status: 'conflicted', target_type: 'fact', min_confidence: 0.5, limit: 100 })
    expect(calls[0]?.url).toBe('/v3/graphs/g1/reviews?status=conflicted&target_type=fact&min_confidence=0.5&limit=100')

    stubFetch({})
    await editCandidate('c1', { payload: { name: 'X' }, version: 2, reason: 'fix' })
    expect(calls[0]?.url).toBe('/v3/candidates/c1')
    expect(calls[0]?.init.method).toBe('PATCH')
    expect(calls[0]?.init.body).toBe(JSON.stringify({ payload: { name: 'X' }, version: 2, reason: 'fix' }))

    stubFetch({ items: [], next_cursor: null })
    await listPublishRecords('g1', { target_type: 'entity', action: 'restore', limit: 100 })
    expect(calls[0]?.url).toBe('/v3/graphs/g1/publish-records?target_type=entity&action=restore&limit=100')

    stubFetch({})
    await restorePublishRecord('pr1', { reason: 'rollback' })
    expect(calls[0]?.url).toBe('/v3/publish-records/pr1/restore')
    expect(calls[0]?.init.method).toBe('POST')
    expect(calls[0]?.init.body).toBe(JSON.stringify({ reason: 'rollback' }))

    stubFetch({})
    await getObjectHistory('fact', 'fct1')
    expect(calls[0]?.url).toBe('/v3/facts/fct1/history')

    stubFetch({})
    await deleteObject('event', 'evt1', 'outdated')
    expect(calls[0]?.url).toBe('/v3/events/evt1?reason=outdated')
    expect(calls[0]?.init.method).toBe('DELETE')

    stubFetch({})
    await updateGraph('g1', { prevent_self_review: true, require_reviewer_role: 'owner' })
    expect(calls[0]?.url).toBe('/v3/graphs/g1')
    expect(calls[0]?.init.method).toBe('PATCH')
    expect(calls[0]?.init.body).toBe(JSON.stringify({ prevent_self_review: true, require_reviewer_role: 'owner' }))
  })
})
