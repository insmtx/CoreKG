import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { send } from '../src/api/request'
import { UnsupportedCommandError } from '../src/api/v3/legacy'
import { numericId, publicIdOf } from '../src/api/v3/legacy-ids'

type Route = {
  method: string
  match: (url: string) => boolean
  body?: unknown
  status?: number
}

function stubFetch(routes: Route[]) {
  const calls: Array<{ url: string; init: RequestInit }> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), init })
      const route = routes.find(
        (item) => item.method === (init.method ?? 'GET') && item.match(String(url)),
      )
      if (route === undefined) {
        throw new Error(`unexpected request: ${init.method} ${url}`)
      }
      return new Response(route.status === 204 ? null : JSON.stringify(route.body ?? {}), {
        status: route.status ?? 200,
        headers: { 'content-type': 'application/json' },
      })
    }),
  )
  return calls
}

const pair = (id: string, question: string) => ({
  id,
  question,
  answer: `${question} answer`,
  source_from: 'manul_import',
  enabled: true,
  created_at: '2026-12-05T00:00:00.000Z',
  updated_at: '2026-12-05T00:00:00.000Z',
  sub_questions: [{ id: `${id}_c`, question: `${question} similar`, created_at: '2026-12-05T00:00:00.000Z' }],
})

describe('qa knowledge base', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('lists pairs in the legacy envelope and maps ids both ways', async () => {
    const forest = numericId('spc_qa')
    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/qa-pairs?') && url.includes('namespace_id=spc_qa'),
        body: { items: [pair('qa_1', 'SLA')], total: 1 },
      },
    ])

    const result = await send('forest.ListQAPair', {
      forest_id: forest,
      limit: 10,
      offset: 0,
      filters: [{ field: 'qa_question', value: ['SLA'] }],
    })

    expect(calls[0]!.url).toContain('q=SLA')
    expect(result.total).toBe(1)
    const main = result.data[0].main
    expect(main.qa_question).toBe('SLA')
    expect(main.qa_answer).toBe('SLA answer')
    expect(main.enable).toBe(1)
    expect(result.data[0].child[0].question).toBe('SLA similar')
    expect(publicIdOf(Number(main.id))).toBe('qa_1')
  })

  it('creates a pair with sub questions', async () => {
    const forest = numericId('spc_qa')
    const calls = stubFetch([
      {
        method: 'POST',
        match: (url) => url === '/v3/qa-pairs',
        body: pair('qa_new', 'Price'),
        status: 201,
      },
    ])

    await send('forest.CreateQAPair', {
      forest_id: forest,
      question: 'Price',
      answer: 'Price answer',
      sub_question: ['cost'],
    })

    const body = JSON.parse(String(calls[0]!.init.body))
    expect(body).toEqual({
      namespace_id: 'spc_qa',
      question: 'Price',
      answer: 'Price answer',
      sub_questions: ['cost'],
    })
  })

  it('patches the main pair and marks removed sub questions as deleted', async () => {
    const forest = numericId('spc_qa')
    numericId('qa_main')
    numericId('qa_child')
    const calls = stubFetch([
      {
        method: 'PATCH',
        match: (url) => url === `/v3/qa-pairs/${publicIdOf('qa_main')}`,
        body: pair('qa_main', 'New'),
      },
    ])

    await send('forest.ModifyQAPair', {
      main: {
        id: String(numericId('qa_main')),
        forest_id: forest,
        type: 'FQA',
        qa_question: 'New',
        qa_answer: 'New answer',
      },
      child: [
        { question: 'kept', is_deleted: false },
        { id: String(numericId('qa_child')), question: 'gone', is_deleted: true },
      ],
    })

    const body = JSON.parse(String(calls[0]!.init.body))
    expect(body.question).toBe('New')
    expect(body.sub_questions).toEqual([
      { question: 'kept', deleted: false },
      { id: 'qa_child', question: 'gone', deleted: true },
    ])
  })

  it('deletes every requested pair', async () => {
    numericId('qa_a')
    numericId('qa_b')
    const calls = stubFetch([
      { method: 'DELETE', match: (url) => url.startsWith('/v3/qa-pairs/'), status: 204 },
    ])

    await send('forest.DeleteQAPair', {
      forest_id: numericId('spc_qa'),
      question_ids: [String(numericId('qa_a')), String(numericId('qa_b'))],
    })

    expect(calls.map((call) => call.url)).toEqual([
      '/v3/qa-pairs/qa_a',
      '/v3/qa-pairs/qa_b',
    ])
  })

  it('toggles qa pair enable through the bulk route', async () => {
    const forest = numericId('spc_qa')
    numericId('qa_toggle')
    const calls = stubFetch([
      {
        method: 'POST',
        match: (url) => url === '/v3/qa-pairs/enabled',
        body: { changed: 1 },
      },
    ])

    await send('forest.SetResourceEnable', {
      enable: -1,
      forest_id: forest,
      resource_ids: [String(numericId('qa_toggle'))],
      resource_type: 'qa_pair',
    })

    const body = JSON.parse(String(calls[0]!.init.body))
    expect(body).toEqual({ namespace_id: 'spc_qa', ids: ['qa_toggle'], enabled: false })
  })

  it('still reports file enable as unsupported', async () => {
    await expect(
      send('forest.SetResourceEnable', {
        enable: 1,
        forest_id: 1,
        resource_ids: ['1'],
        resource_type: 'file',
      }),
    ).rejects.toBeInstanceOf(UnsupportedCommandError)
  })
})
