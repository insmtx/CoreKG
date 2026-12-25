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

const member = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  userId: `usr_${id}`,
  email: `${id}@example.com`,
  phone: '13800138000',
  name,
  avatarUrl: null,
  bio: null,
  sysRole: 'sys_employee',
  status: 'active',
  departmentIds: [],
  ...extra,
})

describe('tenancy settings', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('flattens the department tree into legacy numeric ids', async () => {
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/departments/tree',
        body: {
          items: [
            {
              id: 'dep_root',
              name: '总部',
              parentId: null,
              sort: 0,
              children: [
                { id: 'dep_child', name: '研发', parentId: 'dep_root', sort: 1000, children: [] },
              ],
            },
          ],
        },
      },
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/members?limit='),
        body: { items: [member('mem_1', '张三')], nextCursor: null },
      },
    ])

    const result = (await send('account.GetDepartmentTree', {
      include_employee: true,
    })) as any

    expect(result.departments).toHaveLength(2)
    expect(result.departments[0].Name).toBe('总部')
    expect(publicIdOf(result.departments[0].ID)).toBe('dep_root')
    expect(result.departments[1].ParentID).toBe(result.departments[0].ID)
    expect(result.employees[0].user_name).toBe('mem_1@example.com')
    expect(publicIdOf(result.employees[0].employee_id)).toBe('mem_1')
    expect(result.employees[0].department_ids).toEqual([])
  })

  it('creates a department under the decoded parent id', async () => {
    const parent = numericId('dep_root')
    const calls = stubFetch([
      {
        method: 'POST',
        match: (url) => url === '/v3/departments',
        body: { id: 'dep_new', name: '市场', parentId: 'dep_root', sort: 0, children: [] },
      },
    ])

    const result = (await send('account.CreateDepartment', {
      name: '市场',
      parent_id: parent,
    })) as any

    expect(publicIdOf(result.department.ID)).toBe('dep_new')
    expect(bodyOf(calls[0]!)).toEqual({ name: '市场', parent_id: 'dep_root' })
  })

  it('moves a department by writing the neighbour midpoint as an integer sort', async () => {
    const target = numericId('dep_b')
    const pre = numericId('dep_a')
    const post = numericId('dep_c')
    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/departments/tree'),
        body: {
          items: [
            { id: 'dep_a', name: 'A', parentId: null, sort: 1000, children: [] },
            { id: 'dep_b', name: 'B', parentId: null, sort: 2000, children: [] },
            { id: 'dep_c', name: 'C', parentId: null, sort: 3001, children: [] },
          ],
        },
      },
      {
        method: 'PATCH',
        match: (url) => url === '/v3/departments/dep_b',
      },
    ])

    await send('account.MoveDepartment', {
      department_id: target,
      pre_id: pre,
      post_id: post,
    })

    expect(bodyOf(calls[1]!)).toEqual({ sort: 2000 })
  })

  it('creates a department member with the legacy phone-tail default password', async () => {
    const department = numericId('dep_1')
    const calls = stubFetch([
      {
        method: 'POST',
        match: (url) => url === '/v3/members',
        body: member('mem_2', '李四', { phone: '13912345678', departmentIds: ['dep_1'] }),
      },
    ])

    const result = (await send('account.CreateDepartmentEmployee', {
      employee: {
        department_ids: [department],
        email: 'lisi@example.com',
        name: '李四',
        phone: '13912345678',
        sys_role: 'sys_employee',
      },
    })) as any

    expect(bodyOf(calls[0]!)).toMatchObject({
      email: 'lisi@example.com',
      name: '李四',
      phone: '13912345678',
      sys_role: 'sys_employee',
      department_ids: ['dep_1'],
      password: '12345678',
    })
    expect(publicIdOf(result.employee.uin)).toBe('mem_2')
  })

  it('edits a department member and disables deleted members', async () => {
    const employeeId = numericId('mem_3')
    const calls = stubFetch([
      {
        method: 'PATCH',
        match: (url) => url === '/v3/members/mem_3',
        body: member('mem_3', '王五'),
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/members/mem_3/disable',
        status: 204,
      },
    ])

    await send('account.EditDepartmentEmployee', {
      employee: { employee_id: employeeId, uin: employeeId, name: '王五' },
    })
    await send('account.DeleteEmployeePrivate', { employee_id: employeeId })

    expect(calls.map((call) => `${call.init.method} ${call.url}`)).toEqual([
      'PATCH /v3/members/mem_3',
      'POST /v3/members/mem_3/disable',
    ])
    expect(bodyOf(calls[0]!)).toMatchObject({ name: '王五' })
  })

  it('decrypts the encrypted password when creating a settings member', async () => {
    const calls = stubFetch([
      {
        method: 'POST',
        match: (url) => url === '/v3/members',
        body: member('mem_4', '赵六'),
      },
    ])

    await send('account.CreateEmployee', {
      email: 'zhaoliu@example.com',
      password: encryptPassword('plain-pass'),
      user_name: '赵六',
    })

    expect(bodyOf(calls[0]!).password).toBe('plain-pass')
    expect(bodyOf(calls[0]!).name).toBe('赵六')
  })

  it('pages and filters the member list client-side', async () => {
    stubFetch([
      {
        method: 'GET',
        match: (url) => url.startsWith('/v3/members?limit='),
        body: {
          items: [member('mem_1', '张三'), member('mem_2', '李四'), member('mem_3', '张伟')],
          nextCursor: null,
        },
      },
    ])

    const result = (await send('account.ListEmployeeNickID', {
      limit: 1,
      offset: 1,
      filters: [{ field: 'auto', value: ['张'] }],
    })) as any

    expect(result.total).toBe(2)
    expect(result.Data).toHaveLength(1)
    expect(result.Data[0].user_name).toBe('mem_3@example.com')
  })

  it('lists API keys without exposing internal ids', async () => {
    stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/api-keys',
        body: {
          items: [
            {
              id: 'key_1',
              name: 'default',
              keyPrefix: 'v3_abcd',
              status: 'active',
              expiresAt: '2027-01-01T00:00:00.000Z',
              createdAt: '2026-12-01T00:00:00.000Z',
            },
          ],
        },
      },
    ])

    const result = (await send('account.ListAPIKey', {
      limit: 10,
      offset: 0,
      orderBy: ['created_at desc'],
    })) as any

    expect(result.total).toBe(1)
    expect(result.Data[0]).toMatchObject({
      name: 'default',
      api_key: 'v3_abcd',
      expired_at: '2027-01-01T00:00:00.000Z',
    })
    expect(publicIdOf(result.Data[0].ID)).toBe('key_1')
    expect(JSON.stringify(result.Data)).not.toContain('key_1')
  })

  it('creates and deletes API keys', async () => {
    const keyId = numericId('key_9')
    const calls = stubFetch([
      {
        method: 'POST',
        match: (url) => url === '/v3/api-keys',
        body: { api_key: 'v3_plain', id: 'key_9', name: 'ci' },
      },
      {
        method: 'DELETE',
        match: (url) => url === '/v3/api-keys/key_9',
        status: 204,
      },
    ])

    const created = (await send('account.CreateAPIKey', {
      name: 'ci',
      expired_at: '2027-01-01T00:00:00.000Z',
    })) as any
    await send('account.DeleteAPIKey', { id: keyId })

    expect(bodyOf(calls[0]!)).toEqual({
      name: 'ci',
      expires_at: '2027-01-01T00:00:00.000Z',
    })
    expect(publicIdOf(created.ID)).toBe('key_9')
    expect(calls[1]!.url).toBe('/v3/api-keys/key_9')
  })

  it('resets a member password to the phone tail', async () => {
    const uin = numericId('mem_5')
    const calls = stubFetch([
      {
        method: 'GET',
        match: (url) => url === '/v3/members/mem_5',
        body: member('mem_5', '孙七', { phone: '13600001234' }),
      },
      {
        method: 'POST',
        match: (url) => url === '/v3/members/mem_5/password',
      },
    ])

    await send('account.ResetPassword', { uin })

    expect(bodyOf(calls[1]!)).toEqual({ new_password: '00001234' })
  })

  it('keeps unimplemented settings commands unsupported and empty reads harmless', async () => {
    await expect(send('forest.CreateOrder', { package_id: 1 })).rejects.toBeInstanceOf(
      UnsupportedCommandError,
    )
    await expect(send('forest.CreateTag', { name: 'x' })).rejects.toBeInstanceOf(
      UnsupportedCommandError,
    )
    await expect(send('forest.ListMessage', { limit: 10, offset: 0 })).resolves.toEqual({
      data: [],
      total: 0,
    })
    await expect(send('account.Bindings', {})).resolves.toEqual({ bindings: [], supported: [] })
    await expect(send('account.ChangePasswordNotice', { always_ignore: true })).resolves.toEqual({})
  })
})
