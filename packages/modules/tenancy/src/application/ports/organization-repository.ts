import type { Id } from "@corekg/shared";
import type {
  Department,
  Employee,
  Organization,
  SysRole,
} from "../../domain/organization.js";

/** Organization, membership (employees) and departments. Always org-scoped. */
export interface OrganizationRepository {
  getOrganization(orgId: Id): Promise<Organization | undefined>;
  listOrganizationsForUser(userId: Id): Promise<Organization[]>;
  createOrganization(name: string): Promise<Organization>;
  findEmployee(orgId: Id, userId: Id): Promise<Employee | undefined>;
  listEmployees(orgId: Id): Promise<Employee[]>;
  createEmployee(input: {
    orgId: Id;
    userId: Id;
    uinId: Id;
    sysRole: SysRole;
  }): Promise<Employee>;
  updateEmployee(id: Id, input: { sysRole?: SysRole; status?: string }): Promise<Employee>;
  listDepartments(orgId: Id): Promise<Department[]>;
  createDepartment(input: {
    orgId: Id;
    parentId: Id | null;
    name: string;
    sort?: number;
  }): Promise<Department>;
  updateDepartment(
    id: Id,
    input: { name?: string; parentId?: Id | null; sort?: number },
  ): Promise<Department>;
  setEmployeeDepartments(employeeId: Id, departmentIds: Id[]): Promise<void>;
  hasOrganizations(): Promise<boolean>;
  /** Serializes concurrent first-run initialization inside the current transaction. */
  lockBootstrap(): Promise<void>;
}
