import { afterEach, describe, expect, it, vi } from 'vitest'
import { askChatMessageStream } from '../src/api/v3/domains/chat-v3'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('askChatMessageStream', () => {
  it('parses CRLF-delimited SSE events even when chunks split CRLF pairs', async () => {
    const encoder = new TextEncoder()
    const payload =
      'event: message\r\ndata: {"message_public_id":"m1","role":"assistant"}\r\n\r\n' +
      'event: delta\r\ndata: {"content":"你"}\r\n\r\n' +
      'event: delta\r\ndata: {"content":"好"}\r\n\r\n' +
      'event: references\r\ndata: {"items":[]}\r\n\r\n' +
      'event: done\r\ndata: {"status":"completed","degraded":[],"usage":{"in":1,"out":2}}\r\n\r\n'
    const chunks: Uint8Array[] = []
    for (let index = 0; index < payload.length; index += 7) {
      chunks.push(encoder.encode(payload.slice(index, index + 7)))
    }
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk)
        controller.close()
      },
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(body, {
          status: 200,
          headers: { 'content-type': 'text/event-stream; charset=utf-8' },
        }),
      ),
    )
    const deltas: string[] = []
    const result = await askChatMessageStream('s1', 'q', {
      mode: 'forest',
      onDelta: (delta) => deltas.push(delta),
    })
    expect(deltas).toEqual(['你', '好'])
    expect(result.message.content).toBe('你好')
    expect(result.message.status).toBe('completed')
    expect(result.message.public_id).toBe('m1')
  })
})
