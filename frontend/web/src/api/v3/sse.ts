import type { ChatReferenceResponse } from '@corekg/contracts'
import { rest } from './client'
import { numericId } from './legacy-ids'

export interface RefInfo {
  forest_id: number
  file_id: number
  file_name: string
}

interface DocumentInfo {
  title: string
  namespaceId: string
}

const documents = new Map<string, DocumentInfo>()

export function rememberDocument(id: string, info: DocumentInfo): void {
  documents.set(id, info)
}

export function documentInfoOf(id: string): DocumentInfo | undefined {
  return documents.get(id)
}

/** Cache-only lookup so legacy render code can stay synchronous. */
export function refOf(reference: ChatReferenceResponse): RefInfo {
  const documentId =
    reference.kind === 'passage' ? reference.document_public_id : undefined
  const info = documentId === undefined ? undefined : documents.get(documentId)
  return {
    forest_id: info === undefined || info.namespaceId === '' ? 0 : numericId(info.namespaceId),
    file_id: documentId === undefined ? 0 : numericId(documentId),
    file_name: info?.title ?? '',
  }
}

/** Fetches a missing document title and returns the legacy reference. */
export async function resolveRef(reference: ChatReferenceResponse): Promise<RefInfo> {
  const documentId =
    reference.kind === 'passage' ? reference.document_public_id : undefined
  if (documentId !== undefined && !documents.has(documentId)) {
    try {
      const body = await rest<{
        document: { title: string; namespace_id?: string }
      }>('GET', `/v3/documents/${encodeURIComponent(documentId)}`)
      rememberDocument(documentId, {
        title: body.document.title,
        namespaceId: body.document.namespace_id ?? '',
      })
    } catch {
      // A missing title must not break the answer stream.
    }
  }
  return refOf(reference)
}

interface StreamOptions {
  resolveRef?: (reference: ChatReferenceResponse) => Promise<RefInfo> | RefInfo
}

/** Wraps one already-finished answer in the legacy line protocol. */
export function textToLegacyStream(content: string): ReadableStream<Uint8Array> {
  const lines = [
    { flag: 'search', content: '' },
    { flag: 'answering', content: '' },
    { flag: '', content },
    {},
  ]
    .map((line) => `${JSON.stringify(line)}\n`)
    .join('')
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(lines))
      controller.close()
    },
  })
}

function eventKind(data: Record<string, unknown>): string {
  if (Array.isArray(data.items)) return 'references'
  if (typeof data.content === 'string') return 'delta'
  if (typeof data.code === 'string') return 'error'
  if (data.usage !== undefined || (data.status !== undefined && data.role === undefined)) {
    return 'done'
  }
  return 'message'
}

/**
 * V3 writes SSE blocks; every legacy dialog consumer reads newline-delimited JSON.
 * Split on the blank line by hand so a chunk boundary never cuts a JSON value.
 */
export function toLegacyStream(
  response: Response,
  opts: StreamOptions = {},
): ReadableStream<Uint8Array> {
  const reader = response.body?.getReader()
  if (reader === undefined) {
    throw new Error('stream has no body')
  }
  const resolve = opts.resolveRef ?? resolveRef
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let buffer = ''
  let answering = false
  let closed = false

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (value: unknown) => {
        if (!closed) {
          controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`))
        }
      }
      const finish = () => {
        if (!closed) {
          closed = true
          controller.close()
        }
      }
      write({ flag: 'search', content: '' })

      const handle = async (data: Record<string, unknown>): Promise<boolean> => {
        switch (eventKind(data)) {
          case 'delta':
            if (!answering) {
              answering = true
              write({ flag: 'answering', content: '' })
            }
            write({ flag: '', content: String(data.content) })
            return false
          case 'references': {
            for (const reference of data.items as ChatReferenceResponse[]) {
              write({ flag: 'found', reference: await resolve(reference) })
            }
            return false
          }
          case 'error':
            write({ flag: '', content: `\n[回答中断：${String(data.code)}]` })
            write({})
            return true
          case 'done':
            write({})
            return true
          default:
            return false
        }
      }

      const pump = async () => {
        try {
          while (!closed) {
            const { done, value } = await reader.read()
            if (done) break
            buffer += decoder.decode(value, { stream: true })
            let index = buffer.indexOf('\n\n')
            while (index !== -1) {
              const block = buffer.slice(0, index)
              buffer = buffer.slice(index + 2)
              for (const line of block.split('\n')) {
                if (!line.startsWith('data:')) continue
                const raw = line.slice(5).trim()
                if (!raw) continue
                let data: Record<string, unknown>
                try {
                  data = JSON.parse(raw) as Record<string, unknown>
                } catch {
                  continue
                }
                if (await handle(data)) {
                  finish()
                  return
                }
              }
              index = buffer.indexOf('\n\n')
            }
          }
          finish()
        } catch {
          // Abort or a broken socket: keep the dialog in a terminal state.
          write({})
          finish()
        }
      }
      void pump()
    },
    cancel() {
      closed = true
      void reader.cancel()
    },
  })
  return stream
}
