import { AppError } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { Principal } from "../domain/auth.js";
import type { Department } from "../domain/organization.js";
import type {
  DepartmentCreateInput,
  DepartmentDto,
  DepartmentNode,
  DepartmentUpdateInput,
} from "./dto.js";
import { requireSysAdmin } from "./admin-policy.js";
import type { OrganizationRepository } from "./ports/organization-repository.js";
import type { TransactionManager } from "./ports/transaction.js";

export interface DepartmentDeps {
  organizations: OrganizationRepository;
  transactions: TransactionManager;
}

export class DepartmentService {
  constructor(private readonly deps: DepartmentDeps) {}

  async list(principal: Principal): Promise<DepartmentDto[]> {
    const departments = await this.deps.organizations.listDepartments(principal.orgId);
    const byId = new Map(departments.map((department) => [department.id, department]));
    return departments.map((department) => toDepartmentDto(department, byId));
  }

  async tree(principal: Principal): Promise<DepartmentNode[]> {
    const departments = await this.deps.organizations.listDepartments(principal.orgId);
    const byId = new Map(departments.map((department) => [department.id, department]));
    const nodes = new Map<Id, DepartmentNode>(
      departments.map((department) => [
        department.id,
        { ...toDepartmentDto(department, byId), children: [] },
      ]),
    );
    const roots: DepartmentNode[] = [];
    for (const department of departments) {
      const node = nodes.get(department.id) as DepartmentNode;
      const parent =
        department.parentId === null ? undefined : nodes.get(department.parentId);
      if (parent === undefined) {
        roots.push(node);
      } else {
        parent.children.push(node);
      }
    }
    return roots;
  }

  async create(principal: Principal, input: DepartmentCreateInput): Promise<DepartmentDto> {
    requireSysAdmin(principal);
    const name = input.name.trim();
    if (name.length === 0) {
      throw new AppError("invalid_argument", 400, "name_required");
    }
    const parent = await this.resolveParent(principal.orgId, input.parentId ?? null);
    const parentId = parent?.id ?? null;
    if (await this.deps.organizations.departmentNameTaken(principal.orgId, parentId, name)) {
      throw new AppError("conflict", 409, "department_exists");
    }
    const department = await this.deps.organizations.createDepartment({
      orgId: principal.orgId,
      parentId,
      name,
      ...(input.sort === undefined ? {} : { sort: input.sort }),
    });
    return {
      id: department.publicId,
      name: department.name,
      parentId: parent?.publicId ?? null,
      sort: department.sort,
    };
  }

  async update(
    principal: Principal,
    publicId: string,
    input: DepartmentUpdateInput,
  ): Promise<DepartmentDto> {
    requireSysAdmin(principal);
    const department = await this.requireDepartment(principal.orgId, publicId);
    const name = input.name?.trim();
    if (name !== undefined && name.length === 0) {
      throw new AppError("invalid_argument", 400, "name_required");
    }
    const parent =
      input.parentId === undefined
        ? await this.parentOf(principal.orgId, department)
        : await this.resolveParent(principal.orgId, input.parentId);
    const parentId = parent?.id ?? null;
    if (parentId === department.id) {
      throw new AppError("invalid_argument", 400, "department_cycle");
    }
    if (
      parentId !== null &&
      parentId !== department.parentId &&
      (await this.isDescendant(principal.orgId, department.id, parentId))
    ) {
      throw new AppError("invalid_argument", 400, "department_cycle");
    }
    const finalName = name ?? department.name;
    if (
      (finalName !== department.name || parentId !== department.parentId) &&
      (await this.deps.organizations.departmentNameTaken(
        principal.orgId,
        parentId,
        finalName,
        department.id,
      ))
    ) {
      throw new AppError("conflict", 409, "department_exists");
    }
    const updated = await this.deps.organizations.updateDepartment(department.id, {
      ...(name === undefined ? {} : { name }),
      ...(input.parentId === undefined ? {} : { parentId }),
      ...(input.sort === undefined ? {} : { sort: input.sort }),
    });
    return {
      id: updated.publicId,
      name: updated.name,
      parentId: parent?.publicId ?? null,
      sort: updated.sort,
    };
  }

  async archive(principal: Principal, publicId: string, force: boolean): Promise<void> {
    requireSysAdmin(principal);
    const department = await this.requireDepartment(principal.orgId, publicId);
    await this.deps.transactions.transaction(async (tx) => {
      const members = await tx.organizations.countDepartmentMembers(department.id);
      if (members > 0 && !force) {
        throw new AppError("invalid_argument", 400, "department_not_empty");
      }
      await tx.organizations.archiveDepartment(department.id, force);
    });
  }

  /** Resolves department public ids to internal ids; unknown ids fail as not_found. */
  async resolveIds(orgId: Id, publicIds: string[]): Promise<Id[]> {
    const unique = [...new Set(publicIds)];
    const ids: Id[] = [];
    for (const publicId of unique) {
      const department = await this.deps.organizations.findDepartmentByPublicId(orgId, publicId);
      if (department === undefined) {
        throw new AppError("not_found", 404, "department_not_found");
      }
      ids.push(department.id);
    }
    return ids;
  }

  private async requireDepartment(orgId: Id, publicId: string): Promise<Department> {
    const department = await this.deps.organizations.findDepartmentByPublicId(orgId, publicId);
    if (department === undefined) {
      throw new AppError("not_found", 404, "department_not_found");
    }
    return department;
  }

  private async resolveParent(
    orgId: Id,
    publicId: string | null,
  ): Promise<Department | undefined> {
    if (publicId === null) {
      return undefined;
    }
    return this.requireDepartment(orgId, publicId);
  }

  private async parentOf(
    orgId: Id,
    department: Department,
  ): Promise<Department | undefined> {
    if (department.parentId === null) {
      return undefined;
    }
    return (await this.deps.organizations.listDepartments(orgId)).find(
      (row) => row.id === department.parentId,
    );
  }

  /** True when `candidateParentId` sits below `departmentId` and would close a cycle. */
  private async isDescendant(
    orgId: Id,
    departmentId: Id,
    candidateParentId: Id,
  ): Promise<boolean> {
    const byId = new Map(
      (await this.deps.organizations.listDepartments(orgId)).map((department) => [
        department.id,
        department,
      ]),
    );
    let current = byId.get(candidateParentId);
    while (current !== undefined) {
      if (current.id === departmentId) {
        return true;
      }
      if (current.parentId === null) {
        return false;
      }
      current = byId.get(current.parentId);
    }
    return false;
  }
}

function toDepartmentDto(
  department: Department,
  byId: Map<Id, Department>,
): DepartmentDto {
  return {
    id: department.publicId,
    name: department.name,
    parentId:
      department.parentId === null
        ? null
        : (byId.get(department.parentId)?.publicId ?? null),
    sort: department.sort,
  };
}
