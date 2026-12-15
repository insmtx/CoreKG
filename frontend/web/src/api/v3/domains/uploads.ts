import { uploadWithProgress } from '../client'
import { publicIdOf } from '../legacy-ids'

type Kind = 'image' | 'attachment' | 'avatar' | 'logo'

/** FormData values are strings; keep numeric legacy aliases reversible. */
function spaceRef(value: FormDataEntryValue | null): string | undefined {
  if (typeof value !== 'string' || value === '') return undefined
  const asNumber = Number(value)
  return Number.isFinite(asNumber) ? publicIdOf(asNumber) : value
}

const upload = (kind: Kind) => async (form: FormData, config?: any) => {
  const file = form.get('file')
  if (!(file instanceof File)) throw new Error('file is required')
  const out = new FormData()
  out.append('kind', kind)
  const purpose = form.get('purpose')
  if (typeof purpose === 'string' && purpose) out.append('purpose', purpose)
  const space = spaceRef(form.get('namespace_id') ?? form.get('forest_id'))
  if (space !== undefined) out.append('namespace_id', space)
  out.append('file', file)
  return uploadWithProgress<{ id: string; url: string; filename: string; size: number }>(
    '/v3/uploads',
    out,
    config?.onUploadProgress,
  )
}

export const uploadCommands = {
  'chat.UploadImage': upload('image'),
  'chat.UploadAttachment': upload('attachment'),
  'account.UploadCustomerImage': upload('avatar'),
  'account.UploadOrganizeLogo': upload('logo'),
  'account.UploadWebSiteLogo': upload('logo'),
}
