import type { PublicLoginSettingsResponse } from '@corekg/contracts'
import { rest } from '../client'
import { numericId, publicIdOf } from '../legacy-ids'
import { decryptPassword } from '@/utils/crypto'

interface UinSummary {
  id: string
  orgId: string | null
  name: string
  subjectType: string
  issuer: string
  role: string
}

interface MeResponse {
  user: {
    id: string
    email: string | null
    phone: string | null
    displayName: string | null
    avatarUrl: string | null
    passwordChanged: boolean
  }
  org: { id: string; name: string }
  uin: { id: string; name: string; subjectType: string; orgId: string | null }
}

interface LegacyUinEntry {
  uin: {
    ID: number
    Name: string
    SubjectType: string
    UinStatus: string
    SubjectID: number
  }
  role: string
  company_name: string
  company_status: string
  company_logo: string
  company_quota: unknown
  company_user_id: number
}

function normalizeDomain(value: unknown): string {
  if (typeof value === 'string' && value.length > 0) {
    try {
      return new URL(value.includes('://') ? value : `http://${value}`).hostname
    } catch {
      return value
    }
  }
  return window.location.hostname
}

function uinEntry(uin: {
  id: string
  name: string
  subjectType: string
  orgId: string | null
  role?: string
}, org?: { id: string; name: string }): LegacyUinEntry {
  return {
    uin: {
      ID: numericId(uin.id),
      Name: uin.name,
      SubjectType: uin.subjectType,
      UinStatus: '',
      SubjectID: org ? numericId(org.id) : 0,
    },
    role: uin.role ?? '',
    company_name: org?.name ?? '',
    company_status: '',
    company_logo: '',
    company_quota: undefined,
    company_user_id: 0,
  }
}

/**
 * Legacy login pages read `res.uin` as an array and snake_case `user_info`
 * (`avatar_url`, `password_changed`); V3 returns `uins` for choose-uin and a
 * camelCase user. Map both so the copied pages keep working.
 */
function toLegacyLoginResponse(body: any): any {
  if (!body || typeof body !== 'object') {
    return body
  }
  if (body.login_status === 'success') {
    const uin = body.uin
    const org = body.org
    const user = body.user_info ?? {}
    return {
      ...body,
      user_info: {
        ...user,
        name: user.displayName ?? user.email ?? user.phone ?? '',
        avatar_url: user.avatarUrl ?? '',
        uin: uin ? numericId(uin.id) : 0,
        password_changed: user.passwordChanged ?? true,
        company_quota: undefined,
        company_user_id: 0,
      },
      uin: uin ? [uinEntry(uin, org)] : [],
    }
  }
  if (body.login_status === 'choose_uin' && Array.isArray(body.uins)) {
    return {
      ...body,
      uin: body.uins.map((item: UinSummary) => uinEntry(item)),
    }
  }
  return body
}

/** Legacy login pages read the flat `settingData` shape (`wechat.enable`, `image_url`). */
const loginSetting = async (data: any) => {
  const res = await rest<PublicLoginSettingsResponse>(
    'GET',
    `/v3/auth/settings?domain_name=${encodeURIComponent(
      normalizeDomain(data?.domain_name),
    )}`,
  )
  return {
    wechat: { enable: res.isEnableWechat, appid: res.appId ?? '' },
    wechat_com: {
      enable: res.isEnableWechatcom,
      appid_com: res.appIdCom ?? '',
      agentid: res.agentId ?? '',
    },
    phone: { enable: res.isEnablePhone },
    email: { enable: res.isEnableEmail },
    password: { enable: res.isEnablePassword },
    title: res.title ?? '',
    image_url: res.imageUrl ?? '',
    allow_register: res.allowRegister,
    login_url: res.loginUrl ?? '',
  }
}

const loginPassword = async (data: any) =>
  toLegacyLoginResponse(
    await rest('POST', '/v3/auth/login/password', {
      username: data?.username,
      password: decryptPassword(String(data?.password ?? '')),
      domain_name: normalizeDomain(data?.domain_name),
    }),
  )

const chooseUin = async (data: any) => {
  const uinId =
    typeof data?.uin_id === 'number' ? publicIdOf(data.uin_id) : data?.uin_id
  return toLegacyLoginResponse(
    await rest('POST', '/v3/auth/choose-uin', { ...data, uin_id: uinId }),
  )
}

const switchLogin = async (data: any) =>
  rest<{ jwt_token: string }>('POST', '/v3/auth/switch', {
    uin_id: typeof data?.uin === 'number' ? publicIdOf(data.uin) : data?.uin,
    login_way: data?.login_way,
  })

const listUin = async () => {
  const body = await rest<{ items: UinSummary[] }>('GET', '/v3/auth/uins')
  return { uin: body.items.map((item) => uinEntry(item)) }
}

const companyInfo = async () => {
  const me = await rest<MeResponse>('GET', '/v3/auth/me')
  return { id: me.org.id, name: me.org.name, logo: '' }
}

const editCompanyInfo = async (data: any) => {
  const org = await rest<{ id: string; name: string; logo: string }>(
    'PATCH',
    '/v3/organization',
    { name: data?.name },
  )
  return { id: org.id, name: org.name, logo: org.logo }
}

const personalCenter = async () => {
  const me = await rest<MeResponse>('GET', '/v3/auth/me')
  return {
    user_info: {
      id: me.user.id,
      name: me.user.displayName ?? me.user.email ?? me.user.phone ?? '',
      avatar_url: me.user.avatarUrl ?? '',
      email: me.user.email ?? '',
      phone: me.user.phone ?? '',
      uin: numericId(me.uin.id),
    },
  }
}

const updatePersonalInfo = async (data: any) =>
  rest('PATCH', '/v3/auth/me', {
    ...(typeof data?.name === 'string' ? { name: data.name } : {}),
    ...(typeof data?.avatar_url === 'string' ? { avatar_url: data.avatar_url } : {}),
    ...(typeof data?.bio === 'string' ? { bio: data.bio } : {}),
  })

const oauthLogin = async (data: any) => {
  const provider = data?.login_type ?? data?.way ?? ''
  return toLegacyLoginResponse(
    await rest('POST', `/v3/auth/login/oauth/${encodeURIComponent(provider)}`, {
      ...data,
      state: data?.state ?? '',
      domain_name: normalizeDomain(data?.domain_name),
    }),
  )
}

const oauthRegister = (data: any) => rest('POST', '/v3/auth/register/oauth', data)

export const authCommands = {
  'account.GetLoginSetting': loginSetting,
  'account.LoginByPassword': loginPassword,
  'account.LoginByPasswordPrivate': loginPassword,
  'account.ChooseUin': chooseUin,
  'account.SwitchLogin': switchLogin,
  'account.ListUin': listUin,
  'account.DetailPersonalCenter': personalCenter,
  'account.UpdateUserInfo': updatePersonalInfo,
  'account.GetCompanyInfo': companyInfo,
  'account.EditCompanyInfo': editCompanyInfo,
  'account.GetCompanyAdmins': async () => ({ Data: [] }),
  'account.GetGlobalInfo': async () => ({
    website_info: { website_logo: '', website_name: '' },
  }),
  'account.ForgotPassword': (data: any) =>
    rest('POST', '/v3/auth/password/reset/confirm', {
      channel: 'phone',
      identifier: data?.phone,
      code: data?.code,
      new_password: decryptPassword(String(data?.password ?? '')),
    }),
  'account.RequestPasswordResetCode': (data: any) =>
    rest('POST', '/v3/auth/password/reset/request', {
      channel: 'phone',
      identifier: data?.phone,
    }),
  'account.UpdateAccountPassword': (data: any) =>
    rest('POST', '/v3/auth/password/change', {
      old_password: decryptPassword(String(data?.old_password ?? '')),
      new_password: decryptPassword(String(data?.new_password ?? '')),
    }),
  'account.ChangeDefaultPassword': (data: any) =>
    rest('POST', '/v3/auth/password/change-by-refresh-token', {
      user_id: String(data?.user_id ?? ''),
      refresh_token: String(data?.refresh_token ?? ''),
      old_password: decryptPassword(String(data?.old_password ?? '')),
      new_password: decryptPassword(String(data?.new_password ?? '')),
    }),
  'keapi.CLIAuthInfo': async (data: any) => ({ code: data?.code }),
  'account.CLIAuthApprove': (data: any) =>
    rest('POST', '/v3/auth/cli/approve', data),
  'account.CLIAuthDeny': (data: any) =>
    rest('POST', '/v3/auth/cli/deny', data),
  'account.LoginThird': oauthLogin,
  'account.RegisterThird': oauthRegister,
}
