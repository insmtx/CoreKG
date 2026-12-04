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
  findEmployeeByPublicId(orgId: Id, publicId: string): Promise<Employee | undefined>;
  listEmployees(orgId: Id): Promise<Employee[]>;
  /** Active memberships across every org; used to stop cross-org credential changes. */
  countActiveMemberships(userId: Id): Promise<number>;
  listMembers(
    orgId: Id,
    filter: { status?: string; departmentId?: Id; cursorId?: Id; limit: number },
  ): Promise<Employee[]>;
  createEmployee(input: {
    orgId: Id;
    userId: Id;
    uinId: Id;
    sysRole: SysRole;
  }): Promise<Employee>;
  updateEmployee(id: Id, input: { sysRole?: SysRole; status?: string }): Promise<Employee>;
  listDepartments(orgId: Id): Promise<Department[]>;
  findDepartmentByPublicId(orgId: Id, publicId: string): Promise<Department | undefined>;
  departmentNameTaken(
    orgId: Id,
    parentId: Id | null,
    name: string,
    excludeId?: Id,
  ): Promise<boolean>;
  listEmployeeDepartments(orgId: Id): Promise<Array<{ employeeId: Id; departmentId: Id }>>;
  countDepartmentMembers(departmentId: Id): Promise<number>;
  archiveDepartment(id: Id, force: boolean): Promise<void>;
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
