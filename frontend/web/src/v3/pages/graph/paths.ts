export type GraphPage = 'list' | 'detail' | 'edit' | 'search' | 'resolutions' | 'conflicts' | 'ontology'

export function graphPath(namespaceId: string, page: GraphPage, graphId?: string): string {
  const base = `/namespaces/${encodeURIComponent(namespaceId)}/graph`
  if (page === 'list') return base
  const segment = page === 'search' ? 'search-relationship' : page
  const query = graphId === undefined ? '' : `?id=${encodeURIComponent(graphId)}`
  return `${base}/${segment}${query}`
}
