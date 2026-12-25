import { rest } from '../client'
import { numericId, publicIdOf } from '../legacy-ids'
import { decryptPassword } from '@/utils/crypto'

interface ProviderDto {
  id: string
  type: string
  name: string
  base_url: string
  secret_ref: string
  has_api_key: boolean
  status: string
  created_at: string
  updated_at: string
}

interface ProfileDto {
  id: string
  provider_id: string
  scene: string
  model: string
  status: string
  is_primary: boolean
}

/** Legacy storage kept a full completion URL; V3 providers store the base URL. */
const CHAT_PATH = '/chat/completions'

function idOf(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function baseUrlOf(value: unknown): string {
  return String(value ?? '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/chat\/completions$/, '')
    .replace(/\/+$/, '')
}

function legacyUrlOf(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '')
  return trimmed.endsWith(CHAT_PATH) ? trimmed : `${trimmed}${CHAT_PATH}`
}

/** Legacy UI only knows two OpenAI-compatible vendors; infer the card label from the host. */
function vendorOf(baseUrl: string): 'aliyun' | 'deepseek' {
  return /aliyun|dashscope/i.test(baseUrl) ? 'aliyun' : 'deepseek'
}

function legacyModel(profile: ProfileDto, provider: ProviderDto) {
  return {
    ID: numericId(profile.id),
    show_name: provider.name,
    model_provider: vendorOf(provider.base_url),
    model_name: profile.model,
    model_url: legacyUrlOf(provider.base_url),
    head_url: '',
    user_name: '',
  }
}

async function catalog(): Promise<{ providers: ProviderDto[]; profiles: ProfileDto[] }> {
  const [providers, profiles] = await Promise.all([
    rest<{ items: ProviderDto[] }>('GET', '/v3/models/providers'),
    rest<{ items: ProfileDto[] }>('GET', '/v3/models/profiles'),
  ])
  return {
    providers: providers.items,
    profiles: profiles.items.filter((profile) => profile.scene === 'qa'),
  }
}

async function findProfile(profileId: string): Promise<{
  profile: ProfileDto
  provider: ProviderDto
} | null> {
  const { providers, profiles } = await catalog()
  const profile = profiles.find((item) => item.id === profileId)
  const provider = providers.find((item) => item.id === profile?.provider_id)
  return profile === undefined || provider === undefined ? null : { profile, provider }
}

const listModel = async () => {
  const { providers, profiles } = await catalog()
  return {
    Data: profiles.flatMap((profile) => {
      const provider = providers.find((item) => item.id === profile.provider_id)
      return provider === undefined ? [] : [legacyModel(profile, provider)]
    }),
  }
}

const getModelDetail = async (data: any) => {
  const found = await findProfile(publicIdOf(idOf(data?.id)))
  return found === null ? { data: null } : { data: legacyModel(found.profile, found.provider) }
}

const createModel = async (data: any) => {
  const { profiles } = await catalog()
  const provider = await rest<ProviderDto>('POST', '/v3/models/providers', {
    type: 'openai_compatible',
    name: String(data?.show_name ?? ''),
    base_url: baseUrlOf(data?.model_url),
    ...(data?.api_key ? { api_key: decryptPassword(String(data.api_key)) } : {}),
  })
  try {
    await rest('POST', '/v3/models/profiles', {
      provider_id: provider.id,
      scene: 'qa',
      model: String(data?.model_name ?? ''),
      // Legacy UI allowed many cards but the gateway routes a scene through one primary.
      is_primary: !profiles.some((profile) => profile.is_primary),
    })
  } catch (error) {
    await rest('DELETE', `/v3/models/providers/${encodeURIComponent(provider.id)}`).catch(
      () => undefined,
    )
    throw error
  }
  return {}
}

const updateModel = async (data: any) => {
  const profileId = publicIdOf(idOf(data?.id))
  const found = await findProfile(profileId)
  if (found === null) {
    return {}
  }
  await rest('PATCH', `/v3/models/providers/${encodeURIComponent(found.provider.id)}`, {
    name: String(data?.show_name ?? ''),
    base_url: baseUrlOf(data?.model_url),
    ...(data?.api_key ? { api_key: decryptPassword(String(data.api_key)) } : {}),
  })
  await rest('PATCH', `/v3/models/profiles/${encodeURIComponent(profileId)}`, {
    model: String(data?.model_name ?? ''),
  })
  return {}
}

const deleteModel = async (data: any) => {
  const found = await findProfile(publicIdOf(idOf(data?.id)))
  if (found === null) {
    return {}
  }
  await rest('DELETE', `/v3/models/profiles/${encodeURIComponent(found.profile.id)}`)
  await rest('DELETE', `/v3/models/providers/${encodeURIComponent(found.provider.id)}`)
  return {}
}

/** The legacy page tests unsaved form values; V3 exposes a draft probe for that. */
const testModel = async (data: any) => {
  const result = await rest<{ ok: boolean }>('POST', '/v3/models/providers/test', {
    base_url: baseUrlOf(data?.model_url),
    model: String(data?.model_name ?? ''),
    ...(data?.api_key ? { api_key: decryptPassword(String(data.api_key)) } : {}),
  })
  return { pass: result.ok }
}

export const modelCommands = {
  'chat.ListModel': listModel,
  'chat.GetModelDetail': getModelDetail,
  'chat.CreateModel': createModel,
  'chat.UpdateModel': updateModel,
  'chat.DeleteModel': deleteModel,
  'chat.ModelTest': testModel,
}
