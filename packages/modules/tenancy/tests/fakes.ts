import type { Id } from "@corekg/shared";
import type { AuthDeps } from "../src/application/auth-service.js";
import type { AuthRepository } from "../src/application/ports/auth-repository.js";
import type { IdentityRepository } from "../src/application/ports/identity-repository.js";
import type { LoginSettingRepository } from "../src/application/ports/login-setting-repository.js";
import type { OrganizationRepository } from "../src/application/ports/organization-repository.js";
import type { EmailSender, SmsSender } from "../src/application/external-ports.js";
import { scryptPasswordHasher } from "../src/infrastructure/password-hasher.js";
import { authTokens } from "../src/infrastructure/tokens.js";
import type {
  ApiKey,
  CliSession,
  OAuthState,
  PendingRegistration,
  Principal,
} from "../src/domain/auth.js";
import { hashToken } from "../src/domain/auth.js";
import type { ExternalIdentity, User, UserIdentification } from "../src/domain/identity.js";
import type {
  IntegrationKind,
  IntegrationSetting,
  JwtSetting,
  LoginSetting,
} from "../src/domain/login-setting.js";
import type { Department, Employee, Organization } from "../src/domain/organization.js";
import type { Workspace } from "../src/domain/tenancy.js";

export interface Fakes {
  deps: AuthDeps;
  identity: IdentityRepository;
  organizations: OrganizationRepository;
  auth: AuthRepository;
  loginSettings: LoginSettingRepository;
  sentEmails: Array<{ email: string; code: string }>;
  sentSms: Array<{ phone: string; code: string }>;
  countOrganizations(): number;
  created: {
    user?: User;
    org?: Organization;
    employee?: Employee;
    workspace?: Workspace;
  };
}

function toCliSession(row: {
  id: Id;
  userCode: string;
  userId: Id | null;
  status: string;
  apiKeyId: Id | null;
  expiresAt: Date;
}): CliSession {
  return {
    id: row.id,
    userCode: row.userCode,
    userId: row.userId,
    status: row.status,
    apiKeyId: row.apiKeyId,
    expiresAt: row.expiresAt,
  };
}

export function createFakes(): Fakes {
  let sequence = 1;
  const nextId = (): Id => sequence++;

  const created: Fakes["created"] = {};
  const users = new Map<Id, User>();
  const uins = new Map<Id, UserIdentification>();
  const external = new Map<string, ExternalIdentity>();
  const organizations = new Map<Id, Organization>();
  const employees = new Map<Id, Employee>();
  const departments = new Map<Id, Department>();
  const employeeDepartments = new Map<Id, Id[]>();
  const apiKeys: Array<ApiKey & { keyHash: string }> = [];
  const refreshTokens = new Map<Id, { tokenHash: string; expiresAt: Date }>();
  const codes: Array<{
    scene: string;
    channel: "email" | "phone";
    identifier: string;
    codeHash: string;
    expiresAt: Date;
    consumedAt: Date | null;
  }> = [];
  const attempts = new Map<string, { count: number; windowStart: number }>();
  const oauthStates = new Map<
    string,
    { id: Id; provider: string; domainName: string; redirectUri: string; expiresAt: Date }
  >();
  const pendingRegistrations = new Map<
    string,
    { id: Id; provider: string; profile: unknown; issuer: string; expiresAt: Date }
  >();
  const cliSessions: Array<{
    id: Id;
    deviceCodeHash: string;
    userCode: string;
    userId: Id | null;
    status: string;
    apiKeyId: Id | null;
    apiKeyPlaintext: string | null;
    expiresAt: Date;
  }> = [];
  const loginSettings: LoginSetting[] = [];
  const jwtSettings = new Map<string, JwtSetting>();
  const integrations = new Map<IntegrationKind, IntegrationSetting>();

  const identity: IdentityRepository = {
    async findUserByEmail(email) {
      return [...users.values()].find(
        (user) =>
          user.status === "active" && user.email !== null && user.email.toLowerCase() === email.toLowerCase(),
      );
    },
    async findUserByPublicId(publicId) {
      return [...users.values()].find(
        (user) => user.status === "active" && user.publicId === publicId,
      );
    },
    async findUserByPhone(phone) {
      return [...users.values()].find((user) => user.status === "active" && user.phone === phone);
    },
    async findUserById(id) {
      return users.get(id);
    },
    async createUser(input) {
      const id = nextId();
      const user: User = {
        id,
        publicId: `usr${id}`,
        orgId: null,
        email: input.email ?? null,
        phone: input.phone ?? null,
        displayName: input.displayName ?? null,
        avatarUrl: null,
        bio: null,
        passwordHash: input.passwordHash ?? null,
        passwordChanged: input.passwordHash !== undefined,
        lastLoginAt: null,
        status: "active",
      };
      users.set(id, user);
      created.user = user;
      return user;
    },
    async updateUserPassword(id, passwordHash) {
      const user = users.get(id);
      if (user !== undefined) {
        users.set(id, { ...user, passwordHash, passwordChanged: true });
      }
    },
    async updateUserLastLogin(id) {
      const user = users.get(id);
      if (user !== undefined) {
        users.set(id, { ...user, lastLoginAt: new Date() });
      }
    },
    async updateUserStatus(id, status) {
      const user = users.get(id);
      if (user !== undefined) {
        users.set(id, { ...user, status });
      }
    },
    async updateUserProfile(id, input) {
      const user = users.get(id);
      if (user === undefined) {
        throw new Error("user not found");
      }
      const updated: User = {
        ...user,
        displayName: input.displayName === undefined ? user.displayName : input.displayName,
        avatarUrl: input.avatarUrl === undefined ? user.avatarUrl : input.avatarUrl,
        bio: input.bio === undefined ? user.bio : input.bio,
        phone: input.phone === undefined ? user.phone : input.phone,
      };
      users.set(id, updated);
      return updated;
    },
    async findUinById(id) {
      return uins.get(id);
    },
    async findUinByPublicId(publicId) {
      return [...uins.values()].find((uin) => uin.publicId === publicId);
    },
    async listUins(userId, issuer) {
      return [...uins.values()].filter(
        (uin) =>
          uin.userId === userId &&
          (issuer === undefined || uin.issuer === issuer) &&
          uin.status === "normal",
      );
    },
    async createUin(input) {
      const id = nextId();
      const uin: UserIdentification = {
        id,
        publicId: `uin${id}`,
        userId: input.userId,
        orgId: input.orgId,
        subjectType: input.subjectType,
        issuer: input.issuer,
        name: input.name,
        status: "normal",
        lastLoginAt: null,
      };
      uins.set(id, uin);
      return uin;
    },
    async findExternalIdentity(provider, externalId) {
      return external.get(`${provider}:${externalId}`);
    },
    async createExternalIdentity(input) {
      const id = nextId();
      external.set(`${input.provider}:${input.externalId}`, {
        id,
        provider: input.provider,
        externalId: input.externalId,
        unionId: input.unionId ?? null,
        userId: input.userId,
      });
    },
  };

  const organizationRepository: OrganizationRepository = {
    async getOrganization(orgId) {
      return organizations.get(orgId);
    },
    async listOrganizationsForUser(userId) {
      const orgIds = new Set(
        [...employees.values()].filter((row) => row.userId === userId).map((row) => row.orgId),
      );
      return [...organizations.values()].filter((org) => orgIds.has(org.id));
    },
    async createOrganization(name) {
      const id = nextId();
      const org: Organization = { id, publicId: `org${id}`, name, status: "active" };
      organizations.set(id, org);
      created.org = org;
      return org;
    },
    async findEmployee(orgId, userId) {
      return [...employees.values()].find((row) => row.orgId === orgId && row.userId === userId);
    },
    async findEmployeeByPublicId(orgId, publicId) {
      return [...employees.values()].find(
        (row) => row.orgId === orgId && row.publicId === publicId,
      );
    },
    async listEmployees(orgId) {
      return [...employees.values()].filter((row) => row.orgId === orgId);
    },
    async countActiveMemberships(userId) {
      return [...employees.values()].filter(
        (row) => row.userId === userId && row.status === "active",
      ).length;
    },
    async listMembers(orgId, filter) {
      return [...employees.values()]
        .filter((row) => row.orgId === orgId)
        .filter((row) => filter.status === undefined || row.status === filter.status)
        .filter(
          (row) =>
            filter.departmentId === undefined ||
            (employeeDepartments.get(row.id) ?? []).includes(filter.departmentId),
        )
        .filter((row) => filter.cursorId === undefined || row.id > filter.cursorId)
        .sort((left, right) => left.id - right.id)
        .slice(0, filter.limit);
    },
    async createEmployee(input) {
      const id = nextId();
      const employee: Employee = {
        id,
        publicId: `emp${id}`,
        orgId: input.orgId,
        userId: input.userId,
        uinId: input.uinId,
        sysRole: input.sysRole,
        status: "active",
      };
      employees.set(id, employee);
      created.employee = employee;
      return employee;
    },
    async updateEmployee(id, input) {
      const employee = employees.get(id);
      if (employee === undefined) {
        throw new Error("employee not found");
      }
      const updated: Employee = {
        ...employee,
        sysRole: input.sysRole ?? employee.sysRole,
        status: input.status ?? employee.status,
      };
      employees.set(id, updated);
      return updated;
    },
    async listDepartments(orgId) {
      return [...departments.values()].filter(
        (row) => row.orgId === orgId && row.status !== "archived",
      );
    },
    async findDepartmentByPublicId(orgId, publicId) {
      return [...departments.values()].find(
        (row) => row.orgId === orgId && row.publicId === publicId && row.status !== "archived",
      );
    },
    async departmentNameTaken(orgId, parentId, name, excludeId) {
      return [...departments.values()].some(
        (row) =>
          row.orgId === orgId &&
          row.parentId === parentId &&
          row.name === name &&
          row.id !== excludeId,
      );
    },
    async listEmployeeDepartments(orgId) {
      const orgUserIds = new Set(
        [...employees.values()].filter((row) => row.orgId === orgId).map((row) => row.id),
      );
      return [...employeeDepartments.entries()]
        .filter(([employeeId]) => orgUserIds.has(employeeId))
        .flatMap(([employeeId, departmentIds]) =>
          departmentIds.map((departmentId) => ({ employeeId, departmentId })),
        );
    },
    async countDepartmentMembers(departmentId) {
      return [...employees.values()].filter(
        (employee) =>
          employee.status === "active" &&
          (employeeDepartments.get(employee.id) ?? []).includes(departmentId),
      ).length;
    },
    async archiveDepartment(id, force) {
      const department = departments.get(id);
      if (department !== undefined) {
        departments.set(id, { ...department, status: "archived" });
      }
      if (force) {
        for (const [employeeId, ids] of employeeDepartments.entries()) {
          employeeDepartments.set(
            employeeId,
            ids.filter((departmentId) => departmentId !== id),
          );
        }
      }
    },
    async createDepartment(input) {
      const id = nextId();
      const department: Department = {
        id,
        publicId: `dep${id}`,
        orgId: input.orgId,
        parentId: input.parentId,
        name: input.name,
        sort: input.sort ?? 0,
        status: "active",
      };
      departments.set(id, department);
      return department;
    },
    async updateDepartment(id, input) {
      const department = departments.get(id);
      if (department === undefined) {
        throw new Error("department not found");
      }
      const updated: Department = {
        ...department,
        name: input.name ?? department.name,
        parentId: input.parentId === undefined ? department.parentId : input.parentId,
        sort: input.sort ?? department.sort,
      };
      departments.set(id, updated);
      return updated;
    },
    async setEmployeeDepartments(employeeId, departmentIds) {
      employeeDepartments.set(employeeId, departmentIds);
    },
    async hasOrganizations() {
      return organizations.size > 0;
    },
    async lockBootstrap() {},
  };

  const auth: AuthRepository = {
    async findPrincipalByKeyHash(): Promise<Principal | undefined> {
      return undefined;
    },
    async findPrincipalByUinId(uinId): Promise<Principal | undefined> {
      const uin = uins.get(uinId);
      if (uin === undefined || uin.orgId === null || uin.status !== "normal") {
        return undefined;
      }
      const employee = [...employees.values()].find(
        (row) =>
          row.orgId === uin.orgId && row.userId === uin.userId && row.status === "active",
      );
      if (employee === undefined) {
        return undefined;
      }
      const orgPublicId = organizations.get(uin.orgId)?.publicId;
      const userPublicId = users.get(uin.userId)?.publicId;
      return {
        kind: "user",
        userId: uin.userId,
        orgId: uin.orgId,
        uinId: uin.id,
        employeeId: employee.id,
        sysRole: employee.sysRole,
        ...(orgPublicId === undefined ? {} : { orgPublicId }),
        ...(userPublicId === undefined ? {} : { userPublicId }),
      };
    },
    async createApiKey(input) {
      const id = nextId();
      const row = {
        id,
        publicId: `key${id}`,
        orgId: input.orgId,
        uinId: input.uinId,
        name: input.name,
        keyPrefix: input.plaintext.slice(0, 8),
        status: "active",
        expiresAt: input.expiresAt ?? null,
        createdAt: new Date(),
        keyHash: hashToken(input.plaintext),
      };
      apiKeys.push(row);
      return row;
    },
    async listApiKeys(orgId) {
      return apiKeys.filter((row) => row.orgId === orgId);
    },
    async disableApiKey(orgId, publicId) {
      const row = apiKeys.find((key) => key.orgId === orgId && key.publicId === publicId);
      if (row === undefined) {
        return false;
      }
      row.status = "disabled";
      return true;
    },
    async upsertRefreshToken(userId, tokenHash, expiresAt) {
      refreshTokens.set(userId, { tokenHash, expiresAt });
    },
    async hasRefreshToken(userId, tokenHash) {
      const row = refreshTokens.get(userId);
      return (
        row !== undefined &&
        row.tokenHash === tokenHash &&
        row.expiresAt.getTime() > Date.now()
      );
    },
    async consumeRefreshToken(userId, tokenHash) {
      const row = refreshTokens.get(userId);
      if (row === undefined || row.tokenHash !== tokenHash || row.expiresAt.getTime() <= Date.now()) {
        return false;
      }
      refreshTokens.delete(userId);
      return true;
    },
    async insertVerificationCode(input) {
      codes.push({ ...input, consumedAt: null });
    },
    async consumeVerificationCode(input) {
      const row = [...codes]
        .reverse()
        .find(
          (code) =>
            code.scene === input.scene &&
            code.channel === input.channel &&
            code.identifier === input.identifier &&
            code.codeHash === input.codeHash &&
            code.consumedAt === null &&
            code.expiresAt.getTime() > Date.now(),
        );
      if (row === undefined) {
        return false;
      }
      row.consumedAt = new Date();
      return true;
    },
    async incrementAttempt(key, windowSeconds) {
      const now = Date.now();
      const row = attempts.get(key);
      if (row === undefined || now - row.windowStart >= windowSeconds * 1000) {
        attempts.set(key, { count: 1, windowStart: now });
        return 1;
      }
      row.count += 1;
      return row.count;
    },
    async resetAttempt(key) {
      attempts.delete(key);
    },
    async createPendingRegistration(input) {
      pendingRegistrations.set(input.tokenHash, {
        id: nextId(),
        provider: input.provider,
        profile: input.profile,
        issuer: input.issuer,
        expiresAt: input.expiresAt,
      });
    },
    async consumePendingRegistration(tokenHash): Promise<PendingRegistration | undefined> {
      const row = pendingRegistrations.get(tokenHash);
      if (row === undefined || row.expiresAt.getTime() <= Date.now()) {
        return undefined;
      }
      pendingRegistrations.delete(tokenHash);
      return { id: row.id, provider: row.provider, profile: row.profile, issuer: row.issuer };
    },
    async createOAuthState(input) {
      oauthStates.set(input.stateHash, { id: nextId(), ...input });
    },
    async consumeOAuthState(stateHash): Promise<OAuthState | undefined> {
      const row = oauthStates.get(stateHash);
      if (row === undefined || row.expiresAt.getTime() <= Date.now()) {
        return undefined;
      }
      oauthStates.delete(stateHash);
      return {
        id: row.id,
        provider: row.provider,
        domainName: row.domainName,
        redirectUri: row.redirectUri,
      };
    },
    async createCliSession(input) {
      cliSessions.push({
        id: nextId(),
        deviceCodeHash: input.deviceCodeHash,
        userCode: input.userCode,
        userId: null,
        status: "pending",
        apiKeyId: null,
        apiKeyPlaintext: null,
        expiresAt: input.expiresAt,
      });
    },
    async findCliSessionByDeviceCode(hash): Promise<CliSession | undefined> {
      const row = cliSessions.find(
        (session) => session.deviceCodeHash === hash && session.expiresAt.getTime() > Date.now(),
      );
      return row === undefined ? undefined : toCliSession(row);
    },
    async findCliSessionByUserCode(code): Promise<CliSession | undefined> {
      const row = cliSessions.find(
        (session) => session.userCode === code && session.expiresAt.getTime() > Date.now(),
      );
      return row === undefined ? undefined : toCliSession(row);
    },
    async approveCliSession(code, userId, apiKeyId, plaintext) {
      const row = cliSessions.find(
        (session) => session.userCode === code && session.status === "pending",
      );
      if (row !== undefined) {
        row.status = "approved";
        row.userId = userId;
        row.apiKeyId = apiKeyId;
        row.apiKeyPlaintext = plaintext;
      }
    },
    async denyCliSession(code, userId) {
      const row = cliSessions.find(
        (session) => session.userCode === code && session.status === "pending",
      );
      if (row !== undefined) {
        row.status = "denied";
        row.userId = userId;
      }
    },
    async takeApprovedCliKey(hash): Promise<string | undefined> {
      const row = cliSessions.find(
        (session) => session.deviceCodeHash === hash && session.status === "approved",
      );
      if (row === undefined || row.apiKeyPlaintext === null) {
        return undefined;
      }
      const plaintext = row.apiKeyPlaintext;
      row.status = "denied";
      row.apiKeyPlaintext = null;
      return plaintext;
    },
  };

  const loginSettingRepository: LoginSettingRepository = {
    async findLoginSetting(domainName, path) {
      const candidates = loginSettings.filter(
        (setting) =>
          setting.domainName === domainName &&
          setting.status === "active" &&
          (setting.path === null ||
            setting.path === "" ||
            (path !== undefined && path.startsWith(setting.path))),
      );
      return candidates.sort((left, right) => (right.path?.length ?? 0) - (left.path?.length ?? 0))[0];
    },
    async listLoginSettings() {
      return [...loginSettings];
    },
    async createLoginSetting(input) {
      const id = nextId();
      const setting: LoginSetting = {
        ...input,
        id,
        publicId: `lgs${id}`,
        status: "active",
      };
      loginSettings.push(setting);
      return setting;
    },
    async updateLoginSetting(id, input) {
      const index = loginSettings.findIndex((row) => row.id === id);
      if (index === -1) {
        throw new Error("login setting not found");
      }
      const updated = { ...loginSettings[index], ...input } as LoginSetting;
      loginSettings[index] = updated;
      return updated;
    },
    async deleteLoginSetting(id) {
      const index = loginSettings.findIndex((row) => row.id === id);
      if (index !== -1) {
        loginSettings.splice(index, 1);
      }
    },
    async findJwtSetting(issuer) {
      const setting = jwtSettings.get(issuer);
      return setting?.status === "active" ? setting : undefined;
    },
    async listJwtSettings() {
      return [...jwtSettings.values()];
    },
    async upsertJwtSetting(input) {
      jwtSettings.set(input.issuer, input);
      return input;
    },
    async findIntegrationSetting(kind) {
      return integrations.get(kind);
    },
    async listIntegrationSettings() {
      return [...integrations.values()];
    },
    async upsertIntegrationSetting(kind, config) {
      const setting: IntegrationSetting = {
        id: nextId(),
        kind,
        config: config as Record<string, unknown>,
        status: "active",
      };
      integrations.set(kind, setting);
      return setting;
    },
  };

  const sentEmails: Array<{ email: string; code: string }> = [];
  const sentSms: Array<{ phone: string; code: string }> = [];
  const email: EmailSender = {
    async sendVerifyCode(input) {
      sentEmails.push({ email: input.email, code: input.code });
    },
  };
  const sms: SmsSender = {
    async sendVerifyCode(input) {
      sentSms.push({ phone: input.phone, code: input.code });
    },
  };

  const workspaces = {
    async createWorkspace(orgId: number, name: string): Promise<Workspace> {
      const id = nextId();
      const workspace: Workspace = {
        id,
        publicId: `ws${id}`,
        orgId,
        name,
        status: "active",
      };
      created.workspace = workspace;
      return workspace;
    },
  };

  return {
    deps: {
      identity,
      organizations: organizationRepository,
      auth,
      loginSettings: loginSettingRepository,
      sms,
      email,
      passwords: scryptPasswordHasher,
      tokens: authTokens,
      transactions: {
        transaction: (fn) =>
          fn({
            identity,
            organizations: organizationRepository,
            auth,
            loginSettings: loginSettingRepository,
            workspaces,
          }),
      },
    },
    identity,
    organizations: organizationRepository,
    auth,
    loginSettings: loginSettingRepository,
    sentEmails,
    sentSms,
    created,
    countOrganizations: () => organizations.size,
  };
}
