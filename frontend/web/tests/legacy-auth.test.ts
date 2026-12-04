import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { send } from '../src/api/request'
import { UnsupportedCommandError } from '../src/api/v3/legacy'
import { publicIdOf } from '../src/api/v3/legacy-ids'

type FetchCall = { url: string; init: RequestInit }

function stubFetch(body: unknown, status = 200): FetchCall[] {
  const calls: FetchCall[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), init })
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })
    }),
  )
  return calls
}

function bodyOf(call: FetchCall): unknown {
  return call.init.body === undefined ? undefined : JSON.parse(String(call.init.body))
}

describe('auth commands', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('posts password login without the V2 envelope and maps the response for V2 pages', async () => {
    const calls = stubFetch({
      login_status: 'success',
      jwt_token: 'jwt',
      refresh_token: 'r',
      user_id: 'usr_1',
      user_info: {
        id: 'usr_1',
        email: 'a@b.c',
        phone: null,
        displayName: 'Alice',
        avatarUrl: 'https://img/a.png',
        passwordChanged: true,
      },
      uin: { id: 'uin_abc', orgId: 'org_1', name: 'Alice', subjectType: 'company' },
      org: { id: 'org_1', name: 'Acme' },
    })

    const result = (await send('account.LoginByPassword', {
      username: 'u',
      password: 'p',
    })) as any

    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe('/v3/auth/login/password')
    expect(calls[0]?.init.method).toBe('POST')
    expect(bodyOf(calls[0]!)).toEqual({ username: 'u', password: 'p' })
    expect(result.jwt_token).toBe('jwt')
    expect(result.user_info.name).toBe('Alice')
    expect(result.user_info.avatar_url).toBe('https://img/a.png')
    expect(result.user_info.password_changed).toBe(true)
    expect(typeof result.uin[0].uin.ID).toBe('number')
    expect(result.uin[0].company_name).toBe('Acme')
  })

  it('turns a numeric uin back into the public id for choose-uin', async () => {
    const calls = stubFetch({ login_status: 'success', jwt_token: 'jwt' })
    const { numericId } = await import('../src/api/v3/legacy-ids')

    await send('account.ChooseUin', {
      user_id: 'usr_1',
      refresh_token: 'r',
      uin_id: numericId('uin_xyz'),
    })

    expect(bodyOf(calls[0]!)).toMatchObject({ uin_id: 'uin_xyz' })
  })

  it('maps V3 uins to numeric V2 ids without losing the public id', async () => {
    stubFetch({ items: [{ id: 'uin_abc', name: 'Alice', subjectType: 'company' }] })

    const result = (await send('account.ListUin', {})) as {
      uin: Array<{ uin: { ID: number; Name: string; SubjectType: string } }>
    }

    const id = result.uin[0]!.uin.ID
    expect(typeof id).toBe('number')
    expect(result.uin[0]!.uin.Name).toBe('Alice')
    expect(publicIdOf(id)).toBe('uin_abc')
  })

  it('rejects a command that has no V3 backend yet', async () => {
    await expect(send('account.CreateCompany', { company_name: 'x' })).rejects.toBeInstanceOf(
      UnsupportedCommandError,
    )
    await expect(send('account.CreateCompany', {})).rejects.toThrow('account.CreateCompany')
  })

  it('does not swallow unknown commands', async () => {
    await expect(send('foo.Bar', {})).rejects.toBeInstanceOf(UnsupportedCommandError)
  })
})
