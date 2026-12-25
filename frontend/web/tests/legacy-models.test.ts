import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { send } from '../src/api/request'
import { UnsupportedCommandError } from '../src/api/v3/legacy'
import { numericId, publicIdOf } from '../src/api/v3/legacy-ids'
import { encryptPassword } from '../src/utils/crypto'

type Route = {
  method: string
  match: (url: string) => boolean
  body?: unknown
  status?: number
}

function stubFetch(routes: Route[]) {
  const calls: Array<{ url: string; init: RequestInit }> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), init })
      const route = routes.find(
        (item) => item.method === (init.method ?? 'GET') && item.match(String(url)),
      )
      if (route === undefined) {
        throw new Error(`unexpected request: ${init.method} ${url}`)
      }
      return new Response(route.status === 204 ? null : JSON.stringify(route.body ?? {}), {
        status: route.status ?? 200,
        headers: { 'content-type': 'application/json' },
      })
    }),
  )
  return calls
}

const bodyOf = (call: { init: RequestInit }) => JSON.parse(String(call.init.body))

const provider = (id: string, name: string, baseUrl: string) => ({
  id,
  type: 'openai_compatible',
  name,
  base_url: baseUrl,
  secret_ref: '',
  has_api_key: true,
  status: 'active',
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
})

const profile = (id: string, providerId: string, model: string, isPrimary = false) => ({
  id,
  provider_id: providerId,
  scene: 'qa',
  model,
  status: 'active',
  is_primary: isPrimary,
})

const catalog = (providers: unknown[], profiles: unknown[]) => [
  { method: 'GET', match: (url: string) => url === '/v3/models/providers', body: { items: providers } },
  { method: 'GET', match: (url: string) => url === '/v3/models/profiles', body: { items: profiles } },
]

describe('model settings', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('lists qa profiles as legacy model cards with reversable ids', async () => {
    stubFetch([
      ...catalog(
        [provider('prv_1', 'DeepSeek', 'https://api.deepseek.com')],
        [
          profile('pro_1', 'prv_1', 'deepseek-chat', true),
          { ...profile('pro_2', 'prv_1', 'embed'), scene: 'embedding' },
        ],
      ),
    ])

    const result = (await send('chat.ListModel', {})) as any

    expect(result.Data).toHaveLength(1)
    expect(result.Data[0]).toMatchObject({
      show_name: 'DeepSeek',
      model_provider: 'deepseek',
      model_name: 'deepseek-chat',
      model_url: 'https://api.deepseek.com/chat/completions',
    })
    expect(publicIdOf(result.Data[0].ID)).toBe('pro_1')
  })

  it('serves the edit detail under data', async () => {
    stubFetch(
      catalog(
        [provider('prv_1', '千问', 'https://dashscope.aliyuncs.com/compatible-mode/v1')],
        [profile('pro_1', 'prv_1', 'qwen2.5-72b-instruct')],
      ),
    )

    const result = (await send('chat.GetModelDetail', { id: numericId('pro_1') })) as any

    expect(result.data).toMatchObject({
      model_provider: 'aliyun',
      model_name: 'qwen2.5-72b-instruct',
      model_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    })
  })

  it('creates a provider plus its first primary qa profile', async () => {
    const calls = stubFetch([
      ...catalog([], []),
      {
        method: 'POST',
        match: (url) => url === '/v3/models/providers',
        body: provider('prv_9', 'DeepSeek', 'https://api.deepseek.com'),
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/models/profiles',
        body: profile('pro_9', 'prv_9', 'deepseek-chat', true),
      },
    ])

    await send('chat.CreateModel', {
      show_name: 'DeepSeek',
      model_provider: 'deepseek',
      model_name: 'deepseek-chat',
      model_url: 'https://api.deepseek.com/chat/completions',
      api_key: encryptPassword('plain-key'),
    })

    const providerCall = calls.find(
      (call) => call.init.method === 'POST' && call.url === '/v3/models/providers',
    )!
    expect(bodyOf(providerCall)).toMatchObject({
      type: 'openai_compatible',
      name: 'DeepSeek',
      base_url: 'https://api.deepseek.com',
      api_key: 'plain-key',
    })
    const profileCall = calls.find(
      (call) => call.init.method === 'POST' && call.url === '/v3/models/profiles',
    )!
    expect(bodyOf(profileCall)).toEqual({
      provider_id: 'prv_9',
      scene: 'qa',
      model: 'deepseek-chat',
      is_primary: true,
    })
  })

  it('does not mark later models primary', async () => {
    const calls = stubFetch([
      ...catalog(
        [provider('prv_1', 'DeepSeek', 'https://api.deepseek.com')],
        [profile('pro_1', 'prv_1', 'deepseek-chat', true)],
      ),
      {
        method: 'POST',
        match: (url) => url === '/v3/models/providers',
        body: provider('prv_2', 'Other', 'https://models.test'),
      },
      { method: 'POST', match: (url) => url === '/v3/models/profiles' },
    ])

    await send('chat.CreateModel', {
      show_name: 'Other',
      model_name: 'other-model',
      model_url: 'https://models.test/v1/chat/completions',
      api_key: encryptPassword('k'),
    })

    const profileCall = calls.find(
      (call) => call.init.method === 'POST' && call.url === '/v3/models/profiles',
    )!
    expect(bodyOf(profileCall)).toMatchObject({ is_primary: false })
  })

  it('updates the provider and profile of a card, keeping a blank key', async () => {
    const calls = stubFetch([
      ...catalog(
        [provider('prv_1', 'DeepSeek', 'https://api.deepseek.com')],
        [profile('pro_1', 'prv_1', 'deepseek-chat', true)],
      ),
      { method: 'PATCH', match: (url) => url === '/v3/models/providers/prv_1' },
      { method: 'PATCH', match: (url) => url === '/v3/models/profiles/pro_1' },
    ])

    await send('chat.UpdateModel', {
      id: numericId('pro_1'),
      show_name: 'DeepSeek 2',
      model_name: 'deepseek-reasoner',
      model_url: 'https://api.deepseek.com/chat/completions',
      api_key: '',
    })

    const providerCall = calls.find((call) => call.init.method === 'PATCH')!
    expect(bodyOf(providerCall)).toEqual({
      name: 'DeepSeek 2',
      base_url: 'https://api.deepseek.com',
    })
    const profileCall = calls.find(
      (call) => call.init.method === 'PATCH' && call.url === '/v3/models/profiles/pro_1',
    )!
    expect(bodyOf(profileCall)).toEqual({ model: 'deepseek-reasoner' })
  })

  it('deletes the profile before its provider', async () => {
    const calls = stubFetch([
      ...catalog(
        [provider('prv_1', 'DeepSeek', 'https://api.deepseek.com')],
        [profile('pro_1', 'prv_1', 'deepseek-chat', true)],
      ),
      { method: 'DELETE', match: (url) => url === '/v3/models/profiles/pro_1', status: 204 },
      { method: 'DELETE', match: (url) => url === '/v3/models/providers/prv_1', status: 204 },
    ])

    await send('chat.DeleteModel', { id: numericId('pro_1') })

    expect(calls.map((call) => `${call.init.method} ${call.url}`)).toEqual([
      'GET /v3/models/providers',
      'GET /v3/models/profiles',
      'DELETE /v3/models/profiles/pro_1',
      'DELETE /v3/models/providers/prv_1',
    ])
  })

  it('tests a draft connection and reports the legacy pass flag', async () => {
    const calls = stubFetch([
      {
        method: 'POST',
        match: (url) => url === '/v3/models/providers/test',
        body: { ok: true, latency_ms: 12 },
      },
    ])

    const result = (await send('chat.ModelTest', {
      model_name: 'deepseek-chat',
      model_url: 'https://api.deepseek.com/chat/completions',
      api_key: encryptPassword('plain-key'),
    })) as any

    expect(result).toEqual({ pass: true })
    expect(bodyOf(calls[0]!)).toEqual({
      base_url: 'https://api.deepseek.com',
      model: 'deepseek-chat',
      api_key: 'plain-key',
    })
  })

  it('leaves unrelated model commands unsupported', async () => {
    await expect(send('chat.ListChatAgent', {})).rejects.toBeInstanceOf(
      UnsupportedCommandError,
    )
  })
})
