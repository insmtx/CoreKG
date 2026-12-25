import { beforeEach, describe, expect, it } from 'vitest'
import { rememberDocument, toLegacyStream } from '../src/api/v3/sse'

async function linesOf(stream: ReadableStream<Uint8Array>): Promise<any[]> {
  const text = await new Response(stream).text()
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

function sse(...events: Array<[string, unknown]>): string {
  return events
    .map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    .join('')
}

describe('V3 SSE to legacy lines', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('opens with a search flag and streams deltas once answering', async () => {
    const response = new Response(
      sse(
        ['message', { message_public_id: 'msg_1', role: 'user', status: 'streaming' }],
        ['delta', { content: '你' }],
        ['delta', { content: '好' }],
        ['done', { message_public_id: 'msg_2', status: 'completed', usage: {}, degraded: [] }],
      ),
    )

    const lines = await linesOf(toLegacyStream(response))

    expect(lines[0]).toEqual({ flag: 'search', content: '' })
    expect(lines[1]).toEqual({ flag: 'answering', content: '' })
    expect(lines[2]).toEqual({ flag: '', content: '你' })
    expect(lines[3]).toEqual({ flag: '', content: '好' })
    expect(lines.at(-1)).toEqual({})
    expect(lines.filter((line) => line.flag === 'answering')).toHaveLength(1)
  })

  it('emits one found line per reference from the document cache', async () => {
    rememberDocument('doc_a', { title: 'manual.pdf', namespaceId: 'spc_a' })
    const response = new Response(
      sse(
        [
          'references',
          {
            items: [
              {
                kind: 'passage',
                ref_public_id: 'ref_1',
                type: 'document',
                document_public_id: 'doc_a',
                page: 3,
                block_id: 'b1',
              },
            ],
          },
        ],
        ['done', { message_public_id: 'msg_2', status: 'completed', usage: {}, degraded: [] }],
      ),
    )

    const lines = await linesOf(toLegacyStream(response))
    const found = lines.find((line) => line.flag === 'found')

    expect(found.reference).toEqual({
      forest_id: expect.any(Number),
      file_id: expect.any(Number),
      file_name: 'manual.pdf',
    })
    expect(found.reference.forest_id).toBeGreaterThan(0)
  })

  it('turns an upstream error into an interrupted answer then closes', async () => {
    const response = new Response(
      sse(['error', { code: 'model_timeout', message: 'slow', trace_id: 't' }]),
    )

    const lines = await linesOf(toLegacyStream(response))

    expect(lines[0]).toEqual({ flag: 'search', content: '' })
    expect(lines[1]).toEqual({ flag: '', content: '\n[回答中断：model_timeout]' })
    expect(lines[2]).toEqual({})
  })

  it('reassembles events split across chunks', async () => {
    const text = sse(
      ['delta', { content: 'a' }],
      ['delta', { content: 'b' }],
      ['done', { message_public_id: 'm', status: 'completed', usage: {}, degraded: [] }],
    )
    const bytes = new TextEncoder().encode(text)
    const response = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.slice(0, 7))
          controller.enqueue(bytes.slice(7, 30))
          controller.enqueue(bytes.slice(30))
          controller.close()
        },
      }),
    )

    const lines = await linesOf(toLegacyStream(response))

    expect(lines.filter((line) => line.flag === '')).toEqual([
      { flag: '', content: 'a' },
      { flag: '', content: 'b' },
    ])
    expect(lines.at(-1)).toEqual({})
  })
})
