import type { RetrievalItemResponse } from '@corekg/contracts'
import { rest } from '../client'
import { numericId, publicIdOf } from '../legacy-ids'
import { documentInfoOf, rememberDocument } from '../sse'
import { currentNamespaceId } from '@/v3/namespace/store'

type PassageRetrievalItem = Extract<RetrievalItemResponse, { kind: 'passage' }>

interface NamespaceSummary {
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

async function warmDocuments(items: PassageRetrievalItem[]): Promise<void> {
  const ids = [...new Set(items.map((item) => item.document_public_id))]
  await Promise.all(
    ids.filter((id) => documentInfoOf(id) === undefined).map(async (id) => {
      try {
        const body = await rest<{
          document: { title: string; namespace_id?: string }
        }>('GET', `/v3/documents/${encodeURIComponent(id)}`)
        const namespaceId = body.document.namespace_id ?? ''
        rememberDocument(id, {
          title: body.document.title,
          namespaceId: namespaceId,
        })
      } catch {
        // Search still renders a hit without a cached title.
      }
    }),
  )
}

async function search(namespaceId: string, query: string): Promise<SearchHit[]> {
  if (namespaceId === '' || !query.trim()) {
    return []
  }
  const body = await rest<{ items: RetrievalItemResponse[] }>('POST', '/v3/retrieval/query', {
    namespace_id: namespaceId,
    query,
    top_k: 20,
  })
  const passages = body.items.filter(
    (item): item is PassageRetrievalItem => item.kind === 'passage',
  )
  await warmDocuments(passages)
  return passages.map((item) => {
    const info = documentInfoOf(item.document_public_id)
    const namespaceId = info?.namespaceId ?? item.namespace_id ?? ''
    return {
      id: numericId(item.passage_public_id),
      file_id: numericId(item.document_public_id),
      forest_id: namespaceId === '' ? 0 : numericId(namespaceId),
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
  const hits = await search(publicIdOf(Number(data?.forest_id)), String(data?.text ?? ''))
  return {
    doc_search_result: hits,
    image_search_result: [],
    video_search_result: [],
  }
}

async function forestSearchDoc(data: any): Promise<unknown> {
  const hits = await search(publicIdOf(Number(data?.forest_id)), String(data?.text ?? ''))
  return { doc_search_result: hits }
}

async function namespaceOf(data: any): Promise<string | undefined> {
  const ids: unknown[] = Array.isArray(data?.forest_ids) ? data.forest_ids : []
  if (ids.length > 0) {
    return publicIdOf(Number(ids[0]))
  }
  const body = await rest<{ items: NamespaceSummary[] }>('GET', '/v3/namespaces')
  return body.items[0]?.id
}

async function globalSearch(data: any): Promise<unknown> {
  const namespaceId = await namespaceOf(data)
  const hits =
    namespaceId === undefined ? [] : await search(namespaceId, String(data?.text ?? ''))
  return { doc_search_result: hits }
}

const emptyMedia = (key: string) => () => ({ [key]: [] })

interface LexiconEntryDto {
  id: string
  word: string
  description: string
  children: Array<{ id: string; word: string }>
  created_at: string
  updated_at: string
}

const lexiconQuery = (data: any): string => {
  const query = new URLSearchParams({
    limit: String(Number(data?.limit) || 10),
    offset: String(Number(data?.offset) || 0),
  })
  const word = typeof data?.word === 'string' ? data.word.trim() : ''
  if (word !== '') {
    query.set('word', word)
  }
  return query.toString()
}

function scopedNamespace(body: Record<string, unknown>): Record<string, unknown> {
  const namespaceId = currentNamespaceId()
  return namespaceId === undefined ? body : { ...body, namespace_id: namespaceId }
}

function scopedNamespaceQuery(query: URLSearchParams): URLSearchParams {
  const namespaceId = currentNamespaceId()
  if (namespaceId !== undefined) query.set('namespace_id', namespaceId)
  return query
}

function scopedNamespacePath(path: string): string {
  const namespaceId = currentNamespaceId()
  if (namespaceId === undefined) return path
  const separator = path.includes('?') ? '&' : '?'
  return `${path}${separator}namespace_id=${encodeURIComponent(namespaceId)}`
}

const lexiconList = async (kind: 'synonyms' | 'terms', data: any) => {
  const body = await rest<{ items: LexiconEntryDto[]; total: number }>(
    'GET',
    `/v3/lexicon/${kind}?${scopedNamespaceQuery(new URLSearchParams(lexiconQuery(data))).toString()}`,
  )
  return {
    data: body.items.map((item) => ({
      ID: numericId(item.id),
      word: item.word,
      description: item.description,
      CreatedAt: item.created_at,
      user_name: '',
      synonym_keywords: item.children.map((child) => ({
        ID: numericId(child.id),
        word: child.word,
      })),
    })),
    total: body.total,
  }
}

const lexiconCreate = async (kind: 'synonyms' | 'terms', data: any) => {
  const body = await rest<LexiconEntryDto>('POST', `/v3/lexicon/${kind}`, scopedNamespace({
    word: data?.word,
    ...(kind === 'synonyms'
      ? { child_words: Array.isArray(data?.child_words) ? data.child_words : [] }
      : { description: data?.description }),
  }))
  return { ID: numericId(body.id) }
}

const lexiconUpdate = async (kind: 'synonyms' | 'terms', data: any) => {
  await rest('PATCH', `/v3/lexicon/${kind}/${encodeURIComponent(publicIdOf(Number(data?.id)))}`, scopedNamespace({
    word: data?.word,
    ...(kind === 'synonyms'
      ? { child_words: Array.isArray(data?.child_words) ? data.child_words : [] }
      : { description: data?.description }),
  }))
  return {}
}

const lexiconGet = async (kind: 'synonyms' | 'terms', data: any) => {
  const item = await rest<LexiconEntryDto>(
    'GET',
    scopedNamespacePath(`/v3/lexicon/${kind}/${encodeURIComponent(publicIdOf(Number(data?.id)))}`),
  )
  return {
    data: {
      ID: numericId(item.id),
      word: item.word,
      description: item.description,
      CreatedAt: item.created_at,
      user_name: '',
      synonym_keywords: item.children.map((child) => ({
        ID: numericId(child.id),
        word: child.word,
      })),
    },
  }
}

const lexiconDelete = async (kind: 'synonyms' | 'terms', data: any) => {
  await rest('DELETE', scopedNamespacePath(`/v3/lexicon/${kind}/${encodeURIComponent(publicIdOf(Number(data?.id)))}`))
  return {}
}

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
  'forest.ListSynonymKeywords': (data: any) => lexiconList('synonyms', data),
  'forest.CreateSynonymKeyword': (data: any) => lexiconCreate('synonyms', data),
  'forest.UpdateSynonymKeyword': (data: any) => lexiconUpdate('synonyms', data),
  'forest.GetSynonymKeyword': (data: any) => lexiconGet('synonyms', data),
  'forest.DeleteSynonymKeyword': (data: any) => lexiconDelete('synonyms', data),
  'forest.ListMajorKeywords': (data: any) => lexiconList('terms', data),
  'forest.CreateMajorKeyword': (data: any) => lexiconCreate('terms', data),
  'forest.UpdateMajorKeyword': (data: any) => lexiconUpdate('terms', data),
  'forest.GetMajorKeyword': (data: any) => lexiconGet('terms', data),
  'forest.DeleteMajorKeyword': (data: any) => lexiconDelete('terms', data),
}
