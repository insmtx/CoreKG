import type {
  LexiconCreateRequest,
  LexiconEntryResponse,
  LexiconListResponse,
} from '@corekg/contracts'
import { queryOf, rest } from '../client'

export type LexiconKind = 'synonyms' | 'terms'

const enc = encodeURIComponent
const pathOf = (kind: LexiconKind): string =>
  kind === 'synonyms' ? '/v3/lexicon/synonyms' : '/v3/lexicon/terms'

export function listLexicon(
  kind: LexiconKind,
  namespaceId: string,
  query: { word?: string; limit?: number; offset?: number } = {},
): Promise<LexiconListResponse> {
  return rest(
    'GET',
    `${pathOf(kind)}${queryOf({
      namespace_id: namespaceId,
      word: query.word,
      limit: query.limit,
      offset: query.offset,
    })}`,
  )
}

export function getLexicon(
  kind: LexiconKind,
  namespaceId: string,
  id: string,
): Promise<LexiconEntryResponse> {
  return rest(
    'GET',
    `${pathOf(kind)}/${enc(id)}${queryOf({ namespace_id: namespaceId })}`,
  )
}

export function createLexicon(
  kind: LexiconKind,
  input: LexiconCreateRequest,
): Promise<LexiconEntryResponse> {
  return rest('POST', pathOf(kind), input)
}

export function updateLexicon(
  kind: LexiconKind,
  id: string,
  input: LexiconCreateRequest,
): Promise<LexiconEntryResponse> {
  return rest('PATCH', `${pathOf(kind)}/${enc(id)}`, input)
}

export function deleteLexicon(
  kind: LexiconKind,
  namespaceId: string,
  id: string,
): Promise<void> {
  return rest(
    'DELETE',
    `${pathOf(kind)}/${enc(id)}${queryOf({ namespace_id: namespaceId })}`,
  )
}
