import { rest } from '../client'
import { numericId, publicIdOf } from '../legacy-ids'
import { decryptPassword } from '@/utils/crypto'

interface DepartmentNode {
  id: string
  name: string
  parentId: string | null
  sort: number
  children: DepartmentNode[]
}

interface MemberDto {
  id: string
  email: string | null
  phone: string | null
  name: string | null
  sysRole: string
  status: string
  departmentIds: string[]
}

interface ApiKeyDto {
  id: string
  name: string
  keyPrefix: string
  status: string
  expiresAt: string | null
  createdAt: string
}

function idOf(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function flatten(nodes: DepartmentNode[]): DepartmentNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children ?? [])])
}

/** V3 member ids stand in for both legacy employee ids and uins. */
function legacyEmployee(member: MemberDto) {
  const id = numericId(member.id)
  return {
    uin: id,
    employee_id: id,
    user_name: member.email ?? member.phone ?? member.name ?? '',
    name: member.name ?? '',
    email: member.email ?? '',
    phone: member.phone ?? '',
    role: member.sysRole,
    sys_role: member.sysRole,
    department_ids: member.departmentIds.map(numericId),
    // V3 members expose no creation time; keep the legacy field sortable.
    created_at: new Date(0).toISOString(),
  }
}

function legacyDepartment(department: Omit<DepartmentNode, 'children'>) {
  return {
    ID: numericId(department.id),
    ParentID: department.parentId === null ? 0 : numericId(department.parentId),
    Name: department.name,
    Sort: department.sort,
  }
}

async function departmentTree(): Promise<DepartmentNode[]> {
  const body = await rest<{ items: DepartmentNode[] }>('GET', '/v3/departments/tree')
  return flatten(body.items)
}

const getDepartmentTree = async (data: any) => {
  const departments = await departmentTree()
  const employees = data?.include_employee
    ? await rest<{ items: MemberDto[] }>('GET', '/v3/members?limit=100')
    : { items: [] }
  return {
    departments: departments.map(legacyDepartment),
    employees: employees.items.map(legacyEmployee),
  }
}

const createDepartment = async (data: any) => {
  const parentId = idOf(data?.parent_id)
  const department = await rest<DepartmentNode>('POST', '/v3/departments', {
    name: String(data?.name ?? ''),
    ...(parentId > 0 ? { parent_id: publicIdOf(parentId) } : {}),
  })
  return { department: legacyDepartment(department) }
}

const renameDepartment = async (data: any) => {
  await rest('PATCH', `/v3/departments/${encodeURIComponent(publicIdOf(idOf(data?.id)))}`, {
    name: String(data?.name ?? ''),
  })
  return {}
}

const deleteDepartment = async (data: any) => {
  await rest(
    'DELETE',
    `/v3/departments/${encodeURIComponent(publicIdOf(idOf(data?.id)))}`,
  )
  return {}
}

const moveDepartment = async (data: any) => {
  const targetId = publicIdOf(idOf(data?.department_id))
  const all = await departmentTree()
  const target = all.find((item) => item.id === targetId)
  if (target === undefined) {
    return {}
  }
  const pre = idOf(data?.pre_id) > 0 ? all.find((item) => item.id === publicIdOf(idOf(data.pre_id))) : undefined
  const post = idOf(data?.post_id) > 0 ? all.find((item) => item.id === publicIdOf(idOf(data.post_id))) : undefined
  // V3 stores an integer sort; mirror the legacy midpoint between the neighbours.
  const sort =
    pre !== undefined && post !== undefined
      ? Math.floor((pre.sort + post.sort) / 2)
      : post !== undefined
        ? post.sort - 1
        : pre !== undefined
          ? pre.sort + 1
          : target.sort
  await rest('PATCH', `/v3/departments/${encodeURIComponent(targetId)}`, { sort })
  return {}
}

function memberBody(data: any) {
  return {
    ...(data?.email ? { email: String(data.email) } : {}),
    ...(data?.phone ? { phone: String(data.phone) } : {}),
    name: String(data?.name ?? data?.user_name ?? ''),
    ...(data?.sys_role || data?.role ? { sys_role: data.sys_role ?? data.role } : {}),
    ...(Array.isArray(data?.department_ids)
      ? { department_ids: data.department_ids.map((id: number) => publicIdOf(id)) }
      : {}),
  }
}

const createMember = async (data: any) => {
  const member = await rest<MemberDto>('POST', '/v3/members', {
    ...memberBody(data),
    password: String(data?.password ?? ''),
  })
  return { employee: legacyEmployee(member) }
}

/** Legacy behavior creates members without a password and uses the phone tail as the default. */
const createDepartmentMember = async (data: any) => {
  const employee = data?.employee ?? {}
  const phone = String(employee.phone ?? '')
  return createMember({ ...employee, password: phone.slice(-8) })
}

const editDepartmentMember = async (data: any) => {
  const employee = data?.employee ?? {}
  const id = idOf(employee.employee_id ?? employee.uin)
  const member = await rest<MemberDto>(
    'PATCH',
    `/v3/members/${encodeURIComponent(publicIdOf(id))}`,
    memberBody(employee),
  )
  return { employee: legacyEmployee(member) }
}

const createEmployee = async (data: any) =>
  createMember({
    email: data?.email,
    phone: data?.phone,
    name: data?.user_name ?? data?.name,
    password: data?.password ? decryptPassword(String(data.password)) : '',
  })

const editEmployee = async (data: any) => {
  const id = publicIdOf(idOf(data?.uin))
  await rest(
    'PATCH',
    `/v3/members/${encodeURIComponent(id)}`,
    memberBody({ name: data?.user_name ?? data?.name, phone: data?.phone }),
  )
  if (data?.password) {
    await rest('POST', `/v3/members/${encodeURIComponent(id)}/password`, {
      new_password: decryptPassword(String(data.password)),
    })
  }
  return {}
}

const deleteEmployee = async (data: any) => {
  await rest(
    'POST',
    `/v3/members/${encodeURIComponent(publicIdOf(idOf(data?.employee_id)))}/disable`,
  )
  return {}
}

const resetPassword = async (data: any) => {
  const member = await rest<MemberDto>(
    'GET',
    `/v3/members/${encodeURIComponent(publicIdOf(idOf(data?.uin)))}`,
  )
  await rest(
    'POST',
    `/v3/members/${encodeURIComponent(member.id)}/password`,
    { new_password: (member.phone ?? '').slice(-8) },
  )
  return {}
}

const listEmployee = async (data: any) => {
  // V3 pages by cursor only; over-fetch the requested window and filter here.
  const limit = idOf(data?.limit) || 20
  const offset = idOf(data?.offset)
  const body = await rest<{ items: MemberDto[] }>(
    'GET',
    `/v3/members?limit=${Math.min(offset + limit, 100)}`,
  )
  const filter = (data?.filters ?? []).find((item: any) => item.field === 'auto')
  const keyword = String(filter?.value?.[0] ?? '').trim().toLowerCase()
  const matched = body.items
    .map(legacyEmployee)
    .filter(
      (item) =>
        keyword === '' ||
        [item.user_name, item.name, item.email, item.phone].some((field) =>
          field.toLowerCase().includes(keyword),
        ),
    )
  return { Data: matched.slice(offset, offset + limit), total: matched.length }
}

const listApiKeys = async (data: any) => {
  const body = await rest<{ items: ApiKeyDto[] }>('GET', '/v3/api-keys')
  const orderBy: string[] = Array.isArray(data?.orderBy) ? data.orderBy : []
  const sorted = [...body.items].sort((left, right) => {
    for (const entry of orderBy) {
      const [field, direction] = entry.split(' ')
      const key = (
        { name: 'name', api_key: 'keyPrefix', created_at: 'createdAt', expired_at: 'expiresAt' } as Record<string, keyof ApiKeyDto>
      )[field]
      if (key === undefined) continue
      const a = String(left[key] ?? '')
      const b = String(right[key] ?? '')
      if (a !== b) return (a < b ? -1 : 1) * (direction === 'desc' ? -1 : 1)
    }
    return 0
  })
  const limit = idOf(data?.limit) || 10
  const offset = idOf(data?.offset)
  return {
    Data: sorted.slice(offset, offset + limit).map((item) => ({
      ID: numericId(item.id),
      name: item.name,
      // V3 only returns the prefix after creation; the plaintext is shown once.
      api_key: item.keyPrefix,
      CreatedAt: item.createdAt,
      expired_at: item.expiresAt ?? '',
      status: item.status,
    })),
    total: body.items.length,
  }
}

const createApiKey = async (data: any) => {
  const body = await rest<Record<string, unknown>>('POST', '/v3/api-keys', {
    name: String(data?.name ?? ''),
    ...(data?.expired_at ? { expires_at: String(data.expired_at) } : {}),
  })
  return { ...body, ID: typeof body.id === 'string' ? numericId(body.id) : 0 }
}

const deleteApiKey = async (data: any) => {
  await rest('DELETE', `/v3/api-keys/${encodeURIComponent(publicIdOf(idOf(data?.id)))}`)
  return {}
}

/** Knowledge features with no V3 endpoint yet; reads stay empty so pages render. */
const emptyReads = {
  'account.ListEmployeeNickID': listEmployee,
  // External data sources are not in V3 yet; an empty binding list keeps the
  // home page from showing the generic "not available" toast on every load.
  'account.Bindings': async () => ({ bindings: [], supported: [] }),
  // V3 tracks the default-password state, not a "never remind me" flag, so the
  // acknowledgement is accepted without persisting it.
  'account.ChangePasswordNotice': async () => ({}),
  'forest.ListAnnouncement': async () => ({ data: [] }),
  'forest.ListMessage': async () => ({ data: [], total: 0 }),
}

export const tenancyCommands = {
  'account.GetDepartmentTree': getDepartmentTree,
  'account.CreateDepartment': createDepartment,
  'account.RenameDepartment': renameDepartment,
  'account.DeleteDepartment': deleteDepartment,
  'account.MoveDepartment': moveDepartment,
  'account.CreateDepartmentEmployee': createDepartmentMember,
  'account.CreateDepartmentEmployeePrivate': createDepartmentMember,
  'account.EditDepartmentEmployee': editDepartmentMember,
  'account.EditDepartmentEmployeePrivate': editDepartmentMember,
  'account.CreateEmployee': createEmployee,
  'account.EditEmployee': editEmployee,
  'account.DeleteEmployeePrivate': deleteEmployee,
  'account.ResetPassword': resetPassword,
  'account.ListAPIKey': listApiKeys,
  'account.CreateAPIKey': createApiKey,
  'account.DeleteAPIKey': deleteApiKey,
  ...emptyReads,
}
