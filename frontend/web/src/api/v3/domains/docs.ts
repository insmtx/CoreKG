import { rest, uploadWithProgress } from '../client'
import { numericId, publicIdOf } from '../legacy-ids'
import { UnsupportedCommandError } from '../legacy'
import { currentNamespaceId } from '@/v3/namespace/store'

interface SpaceDto {
  id: string
  name: string
  description: string
  type: string
  status: string
  data_source_type: string
  data_source_subtype: string
  created_at: string
  is_admin?: boolean
}

interface SpaceAclDto {
  public_scope: 'company' | 'custom'
  manager_ids: string[]
  scope_ids: string[]
}

interface NodeDto {
  id: string
  parent_id: string | null
  document_id: string | null
  name: string
  is_dir: boolean
  sort: number
  created_at: string
  tags?: Array<{ id: string; name: string }>
}

interface TagGroupDto {
  id: string
  name: string
  created_at: string
}

interface TagDto {
  id: string
  name: string
  group_id: string
  group_name: string
  created_at: string
}

const unixSeconds = (iso: string): number => Math.floor(Date.parse(iso) / 1000)

interface DocumentDto {
  id: string
  namespace_id?: string
  title: string
  mime_type: string
  current_version_id: number | null
  status: string
  created_at: string
}

interface VersionDto {
  id: string
  version_no: number
  size: number
  mime_type: string
  content_kind: string
  parse_status: string
  index_status: string
  status: string
  parse_error: string
  created_at: string
}

interface QaPairDto {
  id: string
  question: string
  answer: string
  source_from: string
  enabled: boolean
  created_at: string
  updated_at: string
  sub_questions: Array<{ id: string; question: string; created_at: string }>
}

interface PassageDto {
  public_id: string
  section_no: number
  content: string
  content_type: string
  page_start: number | null
  page_end: number | null
}

const PAGE_SIZE = 100

async function fetchSpace(publicId: string): Promise<SpaceDto> {
  return rest<SpaceDto>('GET', `/v3/namespaces/${encodeURIComponent(publicId)}`)
}

async function fetchNode(publicId: string): Promise<NodeDto> {
  return rest<NodeDto>('GET', `/v3/nodes/${encodeURIComponent(publicId)}`)
}

async function fetchDocument(publicId: string): Promise<{ document: DocumentDto; versions: VersionDto[] }> {
  return rest<{ document: DocumentDto; versions: VersionDto[] }>(
    'GET',
    `/v3/documents/${encodeURIComponent(publicId)}`,
  )
}

/** Reads every passage of the current version; 4000 is the UI's practical cap. */
async function passagesOf(documentPublicId: string): Promise<PassageDto[]> {
  const items: PassageDto[] = []
  let cursor: string | null = null
  for (let page = 0; page < 20; page += 1) {
    const query = new URLSearchParams({ limit: '200' })
    if (cursor !== null) {
      query.set('cursor', cursor)
    }
    const body = await rest<{ items: PassageDto[]; next_cursor: string | null }>(
      'GET',
      `/v3/documents/${encodeURIComponent(documentPublicId)}/passages?${query.toString()}`,
    )
    items.push(...body.items)
    cursor = body.next_cursor
    if (cursor === null) {
      break
    }
  }
  return items
}

async function documentIdOfFile(fileId: number): Promise<string | undefined> {
  if (fileId <= 0) {
    return undefined
  }
  const node = await fetchNode(publicIdOf(fileId))
  return node.document_id ?? undefined
}

/** A space is a legacy knowledge base; legacy code derives `forest_type` from the data source. */
export function spaceOf(space: SpaceDto): Record<string, unknown> {
  const dataSourceType = space.data_source_type ?? 'standard'
  const forestType =
    dataSourceType === 'standard'
      ? 'file'
      : dataSourceType === 'qa'
        ? 'qa'
        : 'data'
  return {
    ID: numericId(space.id),
    id: numericId(space.id),
    name: space.name,
    description: space.description,
    is_admin: space.is_admin ?? false,
    forest_type: forestType,
    file_count: 0,
    total_size: 0,
    data_source_type: dataSourceType,
    data_source_subtype: space.data_source_subtype ?? 'standard',
    knowledge_status: 'success',
    CreatedAt: space.created_at,
    UpdatedAt: space.created_at,
  }
}

function namespaceScopedQuery(query: URLSearchParams): URLSearchParams {
  const namespaceId = currentNamespaceId()
  if (namespaceId !== undefined) query.set('namespace_id', namespaceId)
  return query
}

function namespaceScopedBody(body: Record<string, unknown>): Record<string, unknown> {
  const namespaceId = currentNamespaceId()
  return namespaceId === undefined ? body : { ...body, namespace_id: namespaceId }
}

function namespaceScopedPath(path: string): string {
  const namespaceId = currentNamespaceId()
  if (namespaceId === undefined) return path
  const separator = path.includes('?') ? '&' : '?'
  return `${path}${separator}namespace_id=${encodeURIComponent(namespaceId)}`
}

function idOf(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function extOf(name: string): string {
  const match = /\.([^.]+)$/.exec(name)
  return match === null ? '' : `.${match[1]}`
}

function fileOf(node: NodeDto, namespacePublicId: string): Record<string, unknown> {
  return {
    ID: numericId(node.id),
    id: numericId(node.id),
    file_id: numericId(node.id),
    name: node.name,
    file_name: node.name,
    is_dir: node.is_dir,
    parent_id: node.parent_id === null ? 0 : numericId(node.parent_id),
    document_id: node.document_id,
    forest_id: numericId(namespacePublicId),
    size: 0,
    CreatedAt: node.created_at,
    UpdatedAt: node.created_at,
    file_status: 'success',
    file_progress: '',
    enable: true,
    ext: extOf(node.name),
    tag_list:
      node.tags === undefined
        ? null
        : node.tags.map((tag) => ({ tag_id: numericId(tag.id), tag_name: tag.name })),
  }
}

function parseStatusOf(version: VersionDto | undefined): string {
  switch (version?.parse_status) {
    case 'parsed':
      return 'success'
    case 'failed':
      return 'fail'
    case 'uploaded':
    case 'parsing':
      return 'running'
    default:
      return 'success'
  }
}

function indexStatusOf(version: VersionDto | undefined): string {
  switch (version?.index_status) {
    case 'failed':
      return 'fail'
    case 'pending':
    case 'indexing':
      return 'running'
    default:
      return 'success'
  }
}

const listForest = async (data: any) => {
  const body = await rest<{ items: SpaceDto[] }>('GET', '/v3/namespaces')
  const filters: Array<{ field: string; value: string[] }> = data?.filters ?? []
  const forestType = filters.find((item) => item.field === 'forest_type')?.value?.[0]
  const keyword = filters.find((item) => item.field === 'name')?.value?.[0]?.trim().toLowerCase()
  let items = body.items.map(spaceOf)
  if (forestType !== undefined) {
    items = items.filter((item) => item.forest_type === forestType)
  }
  if (keyword) {
    items = items.filter((item) => String(item.name).toLowerCase().includes(keyword))
  }
  const offset = Math.max(idOf(data?.offset), 0)
  const limit = idOf(data?.limit) || PAGE_SIZE
  return {
    Data: items.slice(offset, offset + limit),
    total: items.length,
  }
}

/** Legacy knowledge tree: each space is a forest node, its files are children. */
const getResourceBaseInfo = async () => {
  const body = await rest<{ items: SpaceDto[] }>('GET', '/v3/namespaces')
  const tree = await Promise.all(
    body.items.map(async (space) => {
      const id = numericId(space.id)
      const forest: Record<string, unknown> = {
        ...spaceOf(space),
        node_type: 'forest',
        key: String(id),
        children: [],
      }
      if (space.data_source_type !== 'qa') {
        const docs = await rest<{ items: NodeDto[] }>(
          'GET',
          `/v3/documents/tree?namespace_id=${encodeURIComponent(space.id)}`,
        )
        forest.children = docs.items
          .filter((node) => !node.is_dir)
          .map((node) => ({
            ...fileOf(node, space.id),
            node_type: 'file',
            key: String(numericId(node.id)),
          }))
      }
      return forest
    }),
  )
  return { tree }
}

const createForest = async (data: any) => {
  const space = await rest<SpaceDto>('POST', '/v3/namespaces', {
    name: data?.name,
  })
  const id = numericId(space.id)
  return { ID: id, forest_id: id }
}

const getForest = async (data: any) => {
  const space = await fetchSpace(publicIdOf(idOf(data?.id)))
  const info = spaceOf(space)
  const acl = await rest<SpaceAclDto>(
    'GET',
    `/v3/namespaces/${encodeURIComponent(space.id)}/acl`,
  )
  info.public_scope = acl.public_scope
  info.manager_ids = acl.manager_ids.map((id) => numericId(id))
  info.scope_ids = acl.scope_ids.map((id) => numericId(id))
  if (info.forest_type === 'qa') {
    const page = await rest<{ total: number }>(
      'GET',
      `/v3/qa-pairs?namespace_id=${encodeURIComponent(space.id)}&limit=1`,
    )
    info.file_count = page.total
  }
  return { data: info, graph_info: undefined }
}

const updateForest = async (data: any) => {
  const id = publicIdOf(idOf(data?.id ?? data?.forest_id))
  await rest('PATCH', `/v3/namespaces/${encodeURIComponent(id)}`, {
    ...(data?.name === undefined ? {} : { name: data.name }),
    ...(data?.description === undefined ? {} : { description: data.description }),
  })
  if (data?.public_scope !== undefined || data?.manager_ids !== undefined) {
    await rest('PUT', `/v3/namespaces/${encodeURIComponent(id)}/acl`, {
      public_scope: data.public_scope ?? 'custom',
      manager_ids: (data.manager_ids ?? []).map((value: number) => publicIdOf(value)),
      scope_ids: (data.scope_ids ?? []).map((value: number) => publicIdOf(value)),
    })
  }
  return {}
}

const deleteForest = async (data: any) => {
  const id = publicIdOf(idOf(data?.id ?? data?.forest_id))
  await rest('DELETE', `/v3/namespaces/${encodeURIComponent(id)}`)
  return {}
}

/** `forest_id = 0` is the legacy global lookup used by the tag filter. */
async function taggedEntries(): Promise<Array<{ node: NodeDto; namespacePublicId: string }>> {
  const spaces = await rest<{ items: SpaceDto[] }>('GET', '/v3/namespaces')
  const entries: Array<{ node: NodeDto; namespacePublicId: string }> = []
  for (const space of spaces.items) {
    if (space.data_source_type === 'qa') continue
    const body = await rest<{ items: NodeDto[] }>(
      'GET',
      `/v3/documents/tree?namespace_id=${encodeURIComponent(space.id)}`,
    )
    entries.push(...body.items.map((node) => ({ node, namespacePublicId: space.id })))
  }
  return entries
}

const listFile = async (data: any) => {
  const forestId = idOf(data?.forest_id)
  const filters: Array<{ field: string; value: string[] }> = data?.filters ?? []
  const parentFilter = filters.find((item) => item.field === 'parent_id')
  const nameFilter = filters.find((item) => item.field === 'name')
  const parentId = parentFilter?.value?.[0]
  let entries: Array<{ node: NodeDto; namespacePublicId: string }>
  if (forestId <= 0 && currentNamespaceId() !== undefined) {
    const namespaceId = currentNamespaceId()!
    const query = new URLSearchParams({ namespace_id: namespaceId })
    const parentId = parentFilter?.value?.[0]
    if (parentId !== undefined && parentId !== '' && parentId !== '0') {
      query.set('parent_id', publicIdOf(idOf(parentId)))
    }
    const body = await rest<{ items: NodeDto[] }>(
      'GET',
      `/v3/documents/tree?${query.toString()}`,
    )
    entries = body.items.map((node) => ({ node, namespacePublicId: namespaceId }))
  } else if (forestId <= 0) {
    entries = await taggedEntries()
  } else {
    const namespacePublicId = publicIdOf(forestId)
    const query = new URLSearchParams({ namespace_id: namespacePublicId })
    if (parentId !== undefined && parentId !== '' && parentId !== '0') {
      query.set('parent_id', publicIdOf(idOf(parentId)))
    }
    const body = await rest<{ items: NodeDto[] }>(
      'GET',
      `/v3/documents/tree?${query.toString()}`,
    )
    entries = body.items.map((node) => ({ node, namespacePublicId }))
  }
  const keyword = nameFilter?.value?.[0]?.trim().toLowerCase()
  if (keyword) {
    entries = entries.filter((entry) => entry.node.name.toLowerCase().includes(keyword))
  }
  const tagFilter = filters.find((item) => item.field === 'tag_ids')
  const wantedTags = new Set((tagFilter?.value ?? []).map((value) => Number(value)))
  if (wantedTags.size > 0) {
    entries = entries.filter((entry) =>
      (entry.node.tags ?? []).some((tag) => wantedTags.has(numericId(tag.id))),
    )
  }
  const offset = Math.max(idOf(data?.offset), 0)
  const limit = idOf(data?.limit) || PAGE_SIZE
  return {
    data: entries
      .slice(offset, offset + limit)
      .map((entry) => fileOf(entry.node, entry.namespacePublicId)),
    total: entries.length,
  }
}

const createDir = async (data: any) => {
  const node = await rest<NodeDto>('POST', '/v3/nodes', {
    namespace_id: publicIdOf(idOf(data?.forest_id)),
    name: data?.name,
    is_dir: true,
    ...(idOf(data?.parent_id) > 0 ? { parent_id: publicIdOf(idOf(data.parent_id)) } : {}),
  })
  return { ID: numericId(node.id) }
}

const deletePath = async (data: any) => {
  const ids: number[] = Array.isArray(data?.file_id)
    ? data.file_id
    : data?.file_id === undefined
      ? []
      : [data.file_id]
  for (const id of ids) {
    await rest('DELETE', `/v3/nodes/${encodeURIComponent(publicIdOf(idOf(id)))}`)
  }
  return {}
}

const renamePath = async (data: any) => {
  await rest('PATCH', `/v3/nodes/${encodeURIComponent(publicIdOf(idOf(data?.file_id)))}`, {
    name: data?.new_name,
  })
  return {}
}

const movePath = async (data: any) => {
  const parent = idOf(data?.dst_parent_id)
  await rest('PATCH', `/v3/nodes/${encodeURIComponent(publicIdOf(idOf(data?.file_id)))}`, {
    parent_id: parent > 0 ? publicIdOf(parent) : null,
  })
  return {}
}

/** Ancestors are not in the node payload; walk the parent chain for legacy breadcrumbs. */
async function ancestorsOf(node: NodeDto): Promise<NodeDto[]> {
  const chain: NodeDto[] = []
  let parentId = node.parent_id
  while (parentId !== null && chain.length < 50) {
    const parent = await fetchNode(parentId)
    chain.unshift(parent)
    parentId = parent.parent_id
  }
  return chain
}

const getFileInfo = async (data: any) => {
  const node = await fetchNode(publicIdOf(idOf(data?.file_id)))
  const ancestors = await ancestorsOf(node)
  const base = {
    ID: numericId(node.id),
    file_id: numericId(node.id),
    name: node.name,
    is_dir: node.is_dir,
    size: 0,
    graph_status: 'success',
    desc_status: 'success',
    file_config: { split_config: null },
    parent_id: node.parent_id === null ? 0 : numericId(node.parent_id),
    parent_id_arr: ancestors.map((item) => numericId(item.id)),
    parent_path_arr: ancestors.map((item) => item.name),
    CreatedAt: node.created_at,
    UpdatedAt: node.created_at,
  }
  if (node.document_id === null) {
    return { ...base, parse_status: 'success', knowledge_status: 'success' }
  }
  const details = await fetchDocument(node.document_id)
  const version = details.versions[0]
  const space = await fetchSpace(details.document.namespace_id ?? '')
  return {
    ...base,
    size: version?.size ?? 0,
    forest_id: numericId(space.id),
    forest_type: spaceOf(space).forest_type,
    Forest: { ID: numericId(space.id), name: space.name },
    parse_status: parseStatusOf(version),
    knowledge_status: indexStatusOf(version),
  }
}

const previewFile = async (data: any) => {
  const node = await fetchNode(publicIdOf(idOf(data?.file_id)))
  if (node.document_id === null) {
    throw new Error('file has no document')
  }
  const details = await fetchDocument(node.document_id)
  const version = details.versions[0]
  if (version === undefined) {
    throw new Error('file has no version')
  }
  const result = await rest<{ url: string }>(
    'GET',
    `/v3/documents/${encodeURIComponent(node.document_id)}/versions/${version.version_no}/preview-url`,
  )
  return { url: result.url }
}

const listParseHistory = async () => ({ Data: [] })

/** Legacy `kesearch.ListFileChunk` shape, sourced from the version's passages. */
const listFileChunks = async (data: any) => {
  const fileId = idOf(data?.file_id ?? data?.forest_file_id)
  const documentPublicId = await documentIdOfFile(fileId)
  if (documentPublicId === undefined) {
    return { chunks: [], total: 0 }
  }
  const items = await passagesOf(documentPublicId)
  const chunks = items.map((passage) => ({
    _id: passage.public_id,
    _source: {
      sequence: passage.section_no,
      description: passage.content,
      type:
        passage.content_type === 'table'
          ? 'table'
          : passage.content_type === 'figure'
            ? 'image'
            : 'chunk',
      table: passage.content_type === 'table' ? passage.content : '',
      chunk_size: passage.content.length,
      location:
        passage.page_start === null
          ? undefined
          : {
              page: passage.page_start,
              page_end: passage.page_end ?? passage.page_start,
            },
    },
  }))
  return { chunks, total: chunks.length }
}

const getDocContent = async (data: any) => {
  const documentPublicId = await documentIdOfFile(idOf(data?.file_id))
  if (documentPublicId === undefined) {
    return { status: 'success', content: '' }
  }
  const items = await passagesOf(documentPublicId)
  return {
    status: 'success',
    content: items.map((item) => item.content).join('\n\n'),
  }
}

// V3 has no per-file QA project; the sidebar only uses this to hide those groups.
const defaultProject = async () => ({
  file: { project_id: 0 },
})

function qaPairOf(pair: QaPairDto): Record<string, unknown> {
  return {
    main: {
      id: String(numericId(pair.id)),
      qa_question: pair.question,
      qa_answer: pair.answer,
      created_at: pair.created_at,
      updated_at: pair.updated_at,
      type: 'FQA',
      uin: 0,
      company_id: 0,
      qa_answer_id: pair.id,
      source_from: pair.source_from,
      enable: pair.enabled ? 1 : -1,
    },
    child: pair.sub_questions.map((child) => ({
      id: String(numericId(child.id)),
      question: child.question,
      created_at: child.created_at,
      is_deleted: false,
    })),
  }
}

const listQaPairs = async (data: any) => {
  const namespacePublicId = publicIdOf(idOf(data?.forest_id))
  const filters: Array<{ field: string; value: string[] }> = data?.filters ?? []
  const keyword = filters.find((item) => item.field === 'qa_question')?.value?.[0]?.trim()
  const query = new URLSearchParams({
    namespace_id: namespacePublicId,
    offset: String(Math.max(idOf(data?.offset), 0)),
    limit: String(idOf(data?.limit) || PAGE_SIZE),
  })
  if (keyword) {
    query.set('q', keyword)
  }
  const body = await rest<{ items: QaPairDto[]; total: number }>(
    'GET',
    `/v3/qa-pairs?${query.toString()}`,
  )
  return { data: body.items.map(qaPairOf), total: body.total }
}

const createQaPair = async (data: any) => {
  const pair = await rest<QaPairDto>('POST', '/v3/qa-pairs', {
    namespace_id: publicIdOf(idOf(data?.forest_id)),
    question: data?.question,
    answer: data?.answer,
    sub_questions: data?.sub_question ?? [],
  })
  return { ID: numericId(pair.id) }
}

const modifyQaPair = async (data: any) => {
  const main = data?.main ?? {}
  const child = (data?.child ?? []).map((item: any) => ({
    ...(item?.id === undefined ? {} : { id: publicIdOf(idOf(item.id)) }),
    question: item?.question ?? '',
    deleted: item?.is_deleted === true,
  }))
  await rest('PATCH', `/v3/qa-pairs/${encodeURIComponent(publicIdOf(idOf(main.id)))}`, {
    question: main.qa_question,
    answer: main.qa_answer,
    sub_questions: child,
  })
  return {}
}

const deleteQaPairs = async (data: any) => {
  const ids: string[] = Array.isArray(data?.question_ids) ? data.question_ids : []
  for (const id of ids) {
    await rest('DELETE', `/v3/qa-pairs/${encodeURIComponent(publicIdOf(idOf(id)))}`)
  }
  return {}
}

const uploadQaPairs = async (form: FormData) => {
  const file = form.get('file')
  if (!(file instanceof File)) {
    throw new Error('file is required')
  }
  const out = new FormData()
  out.append('namespace_id', publicIdOf(idOf(form.get('forest_id'))))
  out.append('file', file)
  const result = await uploadWithProgress<{
    items: Array<{ question: string; answer: string }>
    total: number
  }>('/v3/qa-pairs/import', out)
  return { qa_list: result.items, valid_lines: result.total }
}

const commitQaPairs = async (data: any) => {
  await rest('POST', '/v3/qa-pairs/bulk', {
    namespace_id: publicIdOf(idOf(data?.forest_id)),
    items: data?.qa_list ?? [],
  })
  return {}
}

const setResourceEnable = async (data: any) => {
  const enabled = Number(data?.enable) === 1
  if (data?.resource_type !== 'qa_pair') {
    throw new UnsupportedCommandError(`forest.SetResourceEnable: ${data?.resource_type}`)
  }
  const ids: string[] = (data?.resource_ids ?? []).map((id: any) => publicIdOf(idOf(id)))
  await rest('POST', '/v3/qa-pairs/enabled', {
    namespace_id: publicIdOf(idOf(data?.forest_id)),
    ids,
    enabled,
  })
  return {}
}

const getResourcePerm = async (data: any) => {
  if (data?.resource_type !== 'forest_file') {
    throw new UnsupportedCommandError(`forest.GetResourcePerm: ${data?.resource_type}`)
  }
  const documentId = encodeURIComponent(publicIdOf(idOf(data?.resource_id)))
  const acl = await rest<{ scope: string; bans: string[]; allows: string[] }>(
    'GET',
    `/v3/documents/${documentId}/acl`,
  )
  return {
    access_result: {
      BanList: acl.bans.map(numericId),
      ManagerList: [],
      ViewerList: acl.allows.map(numericId),
      ScopeType: acl.scope,
    },
  }
}

const setResourcePerm = async (data: any) => {
  if (data?.resource_type !== 'forest_file') {
    throw new UnsupportedCommandError(`forest.SetResourcePerm: ${data?.resource_type}`)
  }
  const documentId = encodeURIComponent(publicIdOf(idOf(data?.resource_id)))
  await rest('PUT', `/v3/documents/${documentId}/acl`, {
    bans: (data?.ban_list ?? []).map((id: any) => publicIdOf(idOf(id))),
  })
  return {}
}

const uploadFile = async (form: FormData, config?: any) => {
  const namespaceId = idOf(form.get('forest_id'))
  const parentId = idOf(form.get('parent_id'))
  const file = form.get('file')
  if (!(file instanceof File)) {
    throw new Error('file is required')
  }
  const out = new FormData()
  out.append('namespace_id', publicIdOf(namespaceId))
  if (parentId > 0) {
    out.append('parent_id', publicIdOf(parentId))
  }
  out.append('title', file.name)
  out.append('file', file)
  const result = await uploadWithProgress<{ document: DocumentDto }>(
    '/v3/documents',
    out,
    config?.onUploadProgress,
  )
  const id = numericId(result.document.id)
  return { ID: id, file_id: id }
}

const listTagGroup = async (data: any) => {
  const query = new URLSearchParams({
    limit: String(idOf(data?.limit) || 20),
    offset: String(idOf(data?.offset)),
  })
  const body = await rest<{ items: TagGroupDto[]; total: number }>(
    'GET',
    `/v3/tag-groups?${namespaceScopedQuery(query).toString()}`,
  )
  return {
    list: body.items.map((group) => ({
      tag_group_id: numericId(group.id),
      name: group.name,
      create_at: unixSeconds(group.created_at),
    })),
    total: body.total,
  }
}

const createTagGroup = async (data: any) => {
  const body = await rest<TagGroupDto>(
    'POST',
    '/v3/tag-groups',
    namespaceScopedBody({ name: data?.name }),
  )
  return { tag_group_id: numericId(body.id) }
}

const modifyTagGroup = async (data: any) => {
  await rest('PATCH', `/v3/tag-groups/${encodeURIComponent(publicIdOf(idOf(data?.tag_group_id)))}`, namespaceScopedBody({
    name: data?.name,
  }))
  return {}
}

const deleteTagGroup = async (data: any) => {
  await rest('DELETE', namespaceScopedPath(`/v3/tag-groups/${encodeURIComponent(publicIdOf(idOf(data?.tag_group_id)))}`))
  return {}
}

const listResourceTag = async (data: any) => {
  const query = new URLSearchParams({
    limit: String(idOf(data?.limit) || 20),
    offset: String(idOf(data?.offset)),
  })
  if (typeof data?.name === 'string' && data.name.trim() !== '') {
    query.set('name', data.name.trim())
  }
  const body = await rest<{ items: TagDto[]; total: number }>(
    'GET',
    `/v3/tags?${namespaceScopedQuery(query).toString()}`,
  )
  return {
    list: body.items.map((tag) => ({
      tag_id: numericId(tag.id),
      name: tag.name,
      tag_group_id: numericId(tag.group_id),
      tag_group_name: tag.group_name,
      create_at: unixSeconds(tag.created_at),
    })),
    total: body.total,
  }
}

const createResourceTag = async (data: any) => {
  const body = await rest<TagDto>('POST', '/v3/tags', namespaceScopedBody({
    name: data?.name,
    group_id: publicIdOf(idOf(data?.tag_group_id)),
  }))
  return { tag_id: numericId(body.id) }
}

const modifyResourceTag = async (data: any) => {
  await rest('PATCH', `/v3/tags/${encodeURIComponent(publicIdOf(idOf(data?.tag_id)))}`, namespaceScopedBody({
    name: data?.name,
    group_id: publicIdOf(idOf(data?.tag_group_id)),
  }))
  return {}
}

const deleteResourceTag = async (data: any) => {
  await rest('DELETE', namespaceScopedPath(`/v3/tags/${encodeURIComponent(publicIdOf(idOf(data?.tag_id)))}`))
  return {}
}

const getTagTree = async () => {
  const body = await rest<{
    groups: Array<{ id: string; name: string; tags: Array<{ id: string; name: string }> }>
  }>('GET', namespaceScopedPath('/v3/tags/tree'))
  return {
    group_list: body.groups.map((group) => ({
      tag_group_id: numericId(group.id),
      tag_group_name: group.name,
      tag_list: group.tags.map((tag) => ({
        tag_id: numericId(tag.id),
        tag_name: tag.name,
      })),
    })),
    recent_tag_list: [],
  }
}

/** Legacy APIs tag files (nodes); V3 attaches tags to their document. */
const setResourceTag = async (data: any) => {
  const node = await fetchNode(publicIdOf(idOf(data?.resource_id)))
  if (node.document_id === null) {
    throw new Error('file has no document')
  }
  const tagIds: number[] = Array.isArray(data?.tag_ids) ? data.tag_ids : []
  await rest('PUT', `/v3/documents/${encodeURIComponent(node.document_id)}/tags`, {
    tag_ids: tagIds.map((id) => publicIdOf(idOf(id))),
  })
  return {}
}

const empty = async () => ({})

export const docsCommands = {
  'forest.ListForest': listForest,
  'forest.GetResourceBaseInfo': getResourceBaseInfo,
  'forest.CreateForest': createForest,
  'forest.GetForest': getForest,
  'forest.RenameForest': updateForest,
  'forest.UpdateForestDescription': updateForest,
  'forest.UpdateForestWithPerm': updateForest,
  'forest.DeleteForest': deleteForest,
  'forest.ListFile': listFile,
  'forest.CreateDir': createDir,
  'forest.DeletePath': deletePath,
  'forest.RenamePath': renamePath,
  'forest.MovePath': movePath,
  'forest.GetFileInfo': getFileInfo,
  'forest.PreviewFileByURL': previewFile,
  'forest.ListParseHistory': listParseHistory,
  'forest.ListQAPair': listQaPairs,
  'forest.CreateQAPair': createQaPair,
  'forest.ModifyQAPair': modifyQaPair,
  'forest.DeleteQAPair': deleteQaPairs,
  'forest.UploadQAPair': uploadQaPairs,
  'forest.CommitQAPair': commitQaPairs,
  'forest.SetResourceEnable': setResourceEnable,
  'forest.GetResourcePerm': getResourcePerm,
  'forest.SetResourcePerm': setResourcePerm,
  'forest.UploadFile': uploadFile,
  'forest.PreUploadFile': async () => ({ need_upload: true }),
  'forest.UploadFileCallBack': empty,
  'forest.RenewUploadUrl': empty,
  'forest.AbortUpload': empty,
  'forest.GetContent': getDocContent,
  'forest.GetDefaultProject': defaultProject,
  'forest.GetAnalysis': async () => ({ status: 'success', analysis: '' }),
  'forest.GetMindMap': async () => ({ status: 'success', mind_map: '{}' }),
  'forest.GetForestWordCloud': async () => ({ nodes: [], links: [] }),
  'forest.GetForestWordCloudGraph': async () => ({ nodes: [], links: [] }),
  'forest.GetNodesByID': async () => ({ nodes: [], links: [] }),
  'forest.GetHotWords': async () => [],
  'forest.ListTagGroup': listTagGroup,
  'forest.CreateTagGroup': createTagGroup,
  'forest.ModifyTagGroup': modifyTagGroup,
  'forest.DeleteTagGroup': deleteTagGroup,
  'forest.ListResourceTag': listResourceTag,
  'forest.CreateResourceTag': createResourceTag,
  'forest.ModifyResourceTag': modifyResourceTag,
  'forest.DeleteResourceTag': deleteResourceTag,
  'forest.GetTagTree': getTagTree,
  'forest.SetResourceTag': setResourceTag,
  'kesearch.ListFileChunk': listFileChunks,
}
