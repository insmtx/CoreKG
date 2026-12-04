import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { Principal } from "../domain/auth.js";
import type { User } from "../domain/identity.js";
import type { Department, Employee, SysRole } from "../domain/organization.js";
import type {
  MemberCreateInput,
  MemberDto,
  MemberFilter,
  MemberUpdateInput,
} from "./dto.js";
import { requireSysAdmin } from "./admin-policy.js";
import type { PasswordHasher } from "./ports/credentials.js";
import type { IdentityRepository } from "./ports/identity-repository.js";
import type { OrganizationRepository } from "./ports/organization-repository.js";
import type { TransactionManager } from "./ports/transaction.js";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

export interface MemberDeps {
  identity: IdentityRepository;
  organizations: OrganizationRepository;
  passwords: PasswordHasher;
  transactions: TransactionManager;
}

export class MemberService {
  constructor(private readonly deps: MemberDeps) {}

  async list(
    principal: Principal,
    filter: MemberFilter = {},
  ): Promise<{ items: MemberDto[]; nextCursor: string | null }> {
    const limit = Math.min(Math.max(filter.limit ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
    const departmentId = await this.resolveDepartmentId(principal.orgId, filter.department);
    const cursorId =
      filter.cursor === undefined
        ? undefined
        : (await this.deps.organizations.findEmployeeByPublicId(principal.orgId, filter.cursor))
            ?.id;
    if (filter.cursor !== undefined && cursorId === undefined) {
      throw new AppError("invalid_argument", 400, "invalid_cursor");
    }

    const employees = await this.deps.organizations.listMembers(principal.orgId, {
      ...(filter.status === undefined ? {} : { status: filter.status }),
      ...(departmentId === undefined ? {} : { departmentId }),
      ...(cursorId === undefined ? {} : { cursorId }),
      limit,
    });
    const departments = await this.departmentsById(principal.orgId);
    const links = await this.deps.organizations.listEmployeeDepartments(principal.orgId);
    const items: MemberDto[] = [];
    for (const employee of employees) {
      const user = await this.deps.identity.findUserById(employee.userId);
      if (user !== undefined) {
        items.push(toMemberDto(employee, user, links, departments));
      }
    }
    const last = employees.at(-1);
    return {
      items,
      nextCursor: employees.length === limit && last !== undefined ? last.publicId : null,
    };
  }

  async get(principal: Principal, publicId: string): Promise<MemberDto> {
    const employee = await this.requireEmployee(principal.orgId, publicId);
    const user = await this.deps.identity.findUserById(employee.userId);
    if (user === undefined) {
      throw new AppError("not_found", 404, "member_not_found");
    }
    const departments = await this.departmentsById(principal.orgId);
    const links = await this.deps.organizations.listEmployeeDepartments(principal.orgId);
    return toMemberDto(employee, user, links, departments);
  }

  async create(principal: Principal, input: MemberCreateInput): Promise<MemberDto> {
    requireSysAdmin(principal);
    const email = input.email?.trim().toLowerCase() || undefined;
    const phone = input.phone?.trim() || undefined;
    if (email === undefined && phone === undefined) {
      throw new AppError("invalid_argument", 400, "email_or_phone_required");
    }
    if (input.name.trim().length === 0) {
      throw new AppError("invalid_argument", 400, "name_required");
    }
    if (input.password.length < 8 || input.password.length > 128) {
      throw new AppError("invalid_argument", 400, "invalid_password");
    }
    const passwordHash = await this.deps.passwords.hash(input.password);
    const issuerUin = await this.deps.identity.findUinById(principal.uinId);
    if (issuerUin === undefined) {
      throw new AppError("unauthenticated", 401, "unauthenticated");
    }

    const employee = await this.deps.transactions.transaction(async (tx) => {
      const emailUser =
        email === undefined ? undefined : await tx.identity.findUserByEmail(email);
      const phoneUser =
        phone === undefined ? undefined : await tx.identity.findUserByPhone(phone);
      if (emailUser !== undefined && phoneUser !== undefined && emailUser.id !== phoneUser.id) {
        throw new AppError("conflict", 409, "identifier_mismatch");
      }
      const user = emailUser ?? phoneUser;
      if (user !== undefined && (await tx.organizations.findEmployee(principal.orgId, user.id))) {
        throw new AppError("conflict", 409, "member_exists");
      }
      const departments =
        input.departmentIds === undefined
          ? []
          : await resolveDepartments(tx.organizations, principal.orgId, input.departmentIds);
      const created =
        user ??
        (await tx.identity.createUser({
          ...(email === undefined ? {} : { email }),
          ...(phone === undefined ? {} : { phone }),
          displayName: input.name,
          passwordHash,
        }));
      const uin = await tx.identity.createUin({
        userId: created.id,
        orgId: principal.orgId,
        subjectType: "company",
        issuer: issuerUin.issuer,
        name: input.name,
      });
      const row = await tx.organizations.createEmployee({
        orgId: principal.orgId,
        userId: created.id,
        uinId: uin.id,
        sysRole: input.sysRole ?? "sys_employee",
      });
      if (departments.length > 0) {
        await tx.organizations.setEmployeeDepartments(
          row.id,
          departments.map((department) => department.id),
        );
      }
      return row;
    });

    return this.get(principal, employee.publicId);
  }

  async update(
    principal: Principal,
    publicId: string,
    input: MemberUpdateInput,
  ): Promise<MemberDto> {
    requireSysAdmin(principal);
    const employee = await this.requireEmployee(principal.orgId, publicId);

    await this.deps.transactions.transaction(async (tx) => {
      if (input.sysRole !== undefined) {
        await tx.organizations.updateEmployee(employee.id, { sysRole: input.sysRole });
      }
      const profile = {
        ...(input.name === undefined ? {} : { displayName: input.name }),
        ...(input.avatarUrl === undefined ? {} : { avatarUrl: input.avatarUrl }),
        ...(input.bio === undefined ? {} : { bio: input.bio }),
        ...(input.phone === undefined ? {} : { phone: input.phone }),
      };
      if (input.phone !== undefined) {
        const owner = await tx.identity.findUserByPhone(input.phone);
        if (owner !== undefined && owner.id !== employee.userId) {
          throw new AppError("conflict", 409, "phone_exists");
        }
        await this.assertSingleOrgAccount(tx.organizations, employee.userId);
      }
      if (Object.keys(profile).length > 0) {
        await tx.identity.updateUserProfile(employee.userId, profile);
      }
      if (input.departmentIds !== undefined) {
        const departments = await resolveDepartments(
          tx.organizations,
          principal.orgId,
          input.departmentIds,
        );
        await tx.organizations.setEmployeeDepartments(
          employee.id,
          departments.map((department) => department.id),
        );
      }
    });

    return this.get(principal, publicId);
  }

  async disable(principal: Principal, publicId: string): Promise<void> {
    requireSysAdmin(principal);
    const employee = await this.requireEmployee(principal.orgId, publicId);
    await this.deps.organizations.updateEmployee(employee.id, { status: "disabled" });
  }

  async resetPassword(principal: Principal, publicId: string, newPassword: string): Promise<void> {
    requireSysAdmin(principal);
    if (newPassword.length < 8 || newPassword.length > 128) {
      throw new AppError("invalid_argument", 400, "invalid_password");
    }
    const employee = await this.requireEmployee(principal.orgId, publicId);
    await this.assertSingleOrgAccount(this.deps.organizations, employee.userId);
    await this.deps.identity.updateUserPassword(
      employee.userId,
      await this.deps.passwords.hash(newPassword),
    );
  }

  /**
   * A global user in more than one org must change credentials themselves;
   * an org admin setting the shared password/phone would take over the others.
   */
  private async assertSingleOrgAccount(
    organizations: OrganizationRepository,
    userId: Id,
  ): Promise<void> {
    if ((await organizations.countActiveMemberships(userId)) > 1) {
      throw new AppError("conflict", 409, "cross_org_account");
    }
  }

  private async requireEmployee(orgId: Id, publicId: string): Promise<Employee> {
    const employee = await this.deps.organizations.findEmployeeByPublicId(orgId, publicId);
    if (employee === undefined) {
      throw new AppError("not_found", 404, "member_not_found");
    }
    return employee;
  }

  private async resolveDepartmentId(orgId: Id, publicId: string | undefined): Promise<Id | undefined> {
    if (publicId === undefined) {
      return undefined;
    }
    const department = await this.deps.organizations.findDepartmentByPublicId(orgId, publicId);
    if (department === undefined) {
      throw new AppError("not_found", 404, "department_not_found");
    }
    return department.id;
  }

  private async departmentsById(orgId: Id): Promise<Map<Id, Department>> {
    const departments = await this.deps.organizations.listDepartments(orgId);
    return new Map(departments.map((department) => [department.id, department]));
  }
}

async function resolveDepartments(
  organizations: OrganizationRepository,
  orgId: Id,
  publicIds: string[],
): Promise<Department[]> {
  const departments: Department[] = [];
  for (const publicId of publicIds) {
    const department = await organizations.findDepartmentByPublicId(orgId, publicId);
    if (department === undefined) {
      throw new AppError("not_found", 404, "department_not_found");
    }
    departments.push(department);
  }
  return departments;
}

function toMemberDto(
  employee: Employee,
  user: User,
  links: Array<{ employeeId: Id; departmentId: Id }>,
  departments: Map<Id, Department>,
): MemberDto {
  const ids: string[] = [];
  for (const link of links) {
    if (link.employeeId !== employee.id) {
      continue;
    }
    const department = departments.get(link.departmentId);
    if (department !== undefined) {
      ids.push(department.publicId);
    }
  }
  return {
    id: employee.publicId,
    userId: user.publicId,
    email: user.email,
    phone: user.phone,
    name: user.displayName,
    avatarUrl: user.avatarUrl,
    bio: user.bio,
    sysRole: employee.sysRole as SysRole,
    status: employee.status,
    departmentIds: ids,
  };
}
