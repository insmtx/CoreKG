import { rest, uploadWithProgress } from '../client'
import { numericId, publicIdOf } from '../legacy-ids'
import { UnsupportedCommandError } from '../legacy'
import { ensureDefaultWorkspace } from './workspace'

interface SpaceDto {
  id: string
  name: string
  description: string
  type: string
  status: string
  data_source_type: string
  data_source_subtype: string
  created_at: string
}

interface NodeDto {
  id: string
  parent_id: string | null
  document_id: string | null
  name: string
  is_dir: boolean
  sort: number
  created_at: string
}

interface DocumentDto {
  id: string
  space_id: string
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

const PAGE_SIZE = 100

async function fetchSpace(publicId: string): Promise<SpaceDto> {
  return rest<SpaceDto>('GET', `/v3/spaces/${encodeURIComponent(publicId)}`)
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

/** A space is a V2 knowledge base; V2 derives `forest_type` from the data source. */
function spaceOf(space: SpaceDto): Record<string, unknown> {
  const dataSourceType = space.data_source_type ?? 'standard'
  return {
    ID: numericId(space.id),
    id: numericId(space.id),
    name: space.name,
    description: space.description,
    is_admin: true,
    forest_type: dataSourceType === 'standard' ? 'file' : 'data',
    file_count: 0,
    total_size: 0,
    data_source_type: dataSourceType,
    data_source_subtype: space.data_source_subtype ?? 'standard',
    knowledge_status: 'success',
    CreatedAt: space.created_at,
    UpdatedAt: space.created_at,
  }
}

function idOf(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function extOf(name: string): string {
  const match = /\.([^.]+)$/.exec(name)
  return match === null ? '' : `.${match[1]}`
}

function fileOf(node: NodeDto, spacePublicId: string): Record<string, unknown> {
  return {
    ID: numericId(node.id),
    id: numericId(node.id),
    file_id: numericId(node.id),
    name: node.name,
    file_name: node.name,
    is_dir: node.is_dir,
    parent_id: node.parent_id === null ? 0 : numericId(node.parent_id),
    document_id: node.document_id,
    forest_id: numericId(spacePublicId),
    size: 0,
    CreatedAt: node.created_at,
    UpdatedAt: node.created_at,
    file_status: 'success',
    file_progress: '',
    enable: true,
    ext: extOf(node.name),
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
  const body = await rest<{ items: SpaceDto[] }>('GET', '/v3/spaces')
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

const createForest = async (data: any) => {
  if (data?.public_scope !== undefined && data.public_scope !== 'company') {
    throw new UnsupportedCommandError('forest.CreateForest: private scope')
  }
  const workspace = await ensureDefaultWorkspace()
  const space = await rest<SpaceDto>('POST', '/v3/spaces', {
    workspace,
    name: data?.name,
    type: 'team',
    description: data?.description ?? '',
    data_source_type: data?.data_source_type ?? 'standard',
    data_source_subtype: data?.data_source_subtype ?? 'standard',
  })
  const id = numericId(space.id)
  return { ID: id, forest_id: id }
}

const getForest = async (data: any) => {
  const space = await fetchSpace(publicIdOf(idOf(data?.id)))
  return { data: spaceOf(space), graph_info: undefined }
}

const updateForest = async (data: any) => {
  if (data?.public_scope !== undefined && data.public_scope !== 'company') {
    throw new UnsupportedCommandError('forest.UpdateForestWithPerm: private scope')
  }
  const id = publicIdOf(idOf(data?.id ?? data?.forest_id))
  await rest('PATCH', `/v3/spaces/${encodeURIComponent(id)}`, {
    ...(data?.name === undefined ? {} : { name: data.name }),
    ...(data?.description === undefined ? {} : { description: data.description }),
  })
  return {}
}

const deleteForest = async (data: any) => {
  const id = publicIdOf(idOf(data?.id ?? data?.forest_id))
  await rest('DELETE', `/v3/spaces/${encodeURIComponent(id)}`)
  return {}
}

const listFile = async (data: any) => {
  const spacePublicId = publicIdOf(idOf(data?.forest_id))
  const filters: Array<{ field: string; value: string[] }> = data?.filters ?? []
  const parentFilter = filters.find((item) => item.field === 'parent_id')
  const nameFilter = filters.find((item) => item.field === 'name')
  const parentId = parentFilter?.value?.[0]
  const query = new URLSearchParams({ space_id: spacePublicId })
  if (parentId !== undefined && parentId !== '' && parentId !== '0') {
    query.set('parent_id', publicIdOf(idOf(parentId)))
  }
  const body = await rest<{ items: NodeDto[] }>(
    'GET',
    `/v3/documents/tree?${query.toString()}`,
  )
  let nodes = body.items
  const keyword = nameFilter?.value?.[0]?.trim().toLowerCase()
  if (keyword) {
    nodes = nodes.filter((node) => node.name.toLowerCase().includes(keyword))
  }
  const offset = Math.max(idOf(data?.offset), 0)
  const limit = idOf(data?.limit) || PAGE_SIZE
  return {
    data: nodes.slice(offset, offset + limit).map((node) => fileOf(node, spacePublicId)),
    total: nodes.length,
  }
}

const createDir = async (data: any) => {
  const node = await rest<NodeDto>('POST', '/v3/nodes', {
    space_id: publicIdOf(idOf(data?.forest_id)),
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

/** Ancestors are not in the node payload; walk the parent chain for V2 breadcrumbs. */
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
  const space = await fetchSpace(details.document.space_id)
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

const uploadFile = async (form: FormData, config?: any) => {
  const spaceId = idOf(form.get('forest_id'))
  const parentId = idOf(form.get('parent_id'))
  const file = form.get('file')
  if (!(file instanceof File)) {
    throw new Error('file is required')
  }
  const out = new FormData()
  out.append('space_id', publicIdOf(spaceId))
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

const empty = async () => ({})

export const docsCommands = {
  'forest.ListForest': listForest,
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
  'forest.UploadFile': uploadFile,
  'forest.PreUploadFile': async () => ({ need_upload: true }),
  'forest.UploadFileCallBack': empty,
  'forest.RenewUploadUrl': empty,
  'forest.AbortUpload': empty,
  'forest.GetContent': async () => ({ status: 'success', content: '' }),
  'forest.GetAnalysis': async () => ({ status: 'success', analysis: '' }),
  'forest.GetMindMap': async () => ({ status: 'success', mind_map: '{}' }),
  'forest.GetForestWordCloud': async () => ({ nodes: [], links: [] }),
  'forest.GetForestWordCloudGraph': async () => ({ nodes: [], links: [] }),
  'forest.GetNodesByID': async () => ({ nodes: [], links: [] }),
  'forest.GetHotWords': async () => [],
  'kesearch.ListFileChunk': async () => ({ chunks: [] }),
}
