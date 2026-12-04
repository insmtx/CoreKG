import { rest } from '../client'
import { numericId, publicIdOf } from '../legacy-ids'
import { documentInfoOf, rememberDocument } from '../sse'

interface RetrievalItem {
  passage_public_id: string
  document_public_id: string
  content: string
  page_start: number | null
  scores: { final: number }
}

interface SpaceSummary {
  id: string
  name: string
}

interface SearchHit {
  id: number
  file_id: number
  forest_id: number
  highlighted_file_name: string
  highlights: Array<{ highlighted_description: string; location: number[] }>
  score: number
}

async function warmDocuments(items: RetrievalItem[]): Promise<void> {
  const ids = [...new Set(items.map((item) => item.document_public_id))]
  await Promise.all(
    ids.filter((id) => documentInfoOf(id) === undefined).map(async (id) => {
      try {
        const body = await rest<{ document: { title: string; space_id: string } }>(
          'GET',
          `/v3/documents/${encodeURIComponent(id)}`,
        )
        rememberDocument(id, {
          title: body.document.title,
          spaceId: body.document.space_id,
        })
      } catch {
        // Search still renders a hit without a cached title.
      }
    }),
  )
}

async function search(spaceIds: string[], query: string): Promise<SearchHit[]> {
  if (spaceIds.length === 0 || !query.trim()) {
    return []
  }
  const body = await rest<{ items: RetrievalItem[] }>('POST', '/v3/retrieval/query', {
    space_public_ids: spaceIds,
    query,
    top_k: 20,
  })
  await warmDocuments(body.items)
  return body.items.map((item) => {
    const info = documentInfoOf(item.document_public_id)
    return {
      id: numericId(item.passage_public_id),
      file_id: numericId(item.document_public_id),
      forest_id: info === undefined ? 0 : numericId(info.spaceId),
      highlighted_file_name: info?.title ?? '',
      highlights: [
        {
          highlighted_description: item.content,
          location: item.page_start === null ? [] : [item.page_start],
        },
      ],
      score: item.scores.final,
    }
  })
}

async function forestSearch(data: any): Promise<unknown> {
  const hits = await search([publicIdOf(Number(data?.forest_id))], String(data?.text ?? ''))
  return {
    doc_search_result: hits,
    image_search_result: [],
    video_search_result: [],
  }
}

async function forestSearchDoc(data: any): Promise<unknown> {
  const hits = await search([publicIdOf(Number(data?.forest_id))], String(data?.text ?? ''))
  return { doc_search_result: hits }
}

async function spacesOf(data: any): Promise<string[]> {
  const ids: unknown[] = Array.isArray(data?.forest_ids) ? data.forest_ids : []
  if (ids.length > 0) {
    return ids.map((id) => publicIdOf(Number(id)))
  }
  const body = await rest<{ items: SpaceSummary[] }>('GET', '/v3/spaces')
  return body.items.map((item) => item.id)
}

async function globalSearch(data: any): Promise<unknown> {
  const hits = await search(await spacesOf(data), String(data?.text ?? ''))
  return { doc_search_result: hits }
}

const emptyMedia = (key: string) => () => ({ [key]: [] })

export const searchCommands = {
  'kesearch.ForestSearch': forestSearch,
  'kesearch.ForestSearchDoc': forestSearchDoc,
  'kesearch.ForestSearchImage': emptyMedia('image_search_result'),
  'kesearch.ForestSearchVideo': emptyMedia('video_search_result'),
  'kesearch.GlobalSearch': globalSearch,
  'kesearch.GlobalSearchDoc': globalSearch,
  'kesearch.GlobalSearchForest': emptyMedia('forest_search_result'),
  'kesearch.GlobalSearchImage': emptyMedia('image_search_result'),
  'kesearch.GlobalSearchVideo': emptyMedia('video_search_result'),
  'kesearch.GlobalSearchAgent': emptyMedia('agent_search_result'),
}
