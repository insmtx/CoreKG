import { sql } from "kysely";
import { withPublicIdRetry, type Db } from "@corekg/framework";
import type { Id } from "@corekg/shared";
import type { OrganizationRepository } from "../application/ports/organization-repository.js";
import type { Department, Employee, Organization, SysRole } from "../domain/organization.js";

interface OrganizationRow {
  id: string;
  public_id: string;
  name: string;
  status: string;
}

interface EmployeeRow {
  id: string;
  public_id: string;
  org_id: string;
  user_id: string;
  uin_id: string;
  sys_role: string;
  status: string;
}

interface DepartmentRow {
  id: string;
  public_id: string;
  org_id: string;
  parent_id: string | null;
  name: string;
  sort: number;
  status: string;
}

const ORGANIZATION_COLUMNS = sql`id, public_id, name, status`;
const EMPLOYEE_COLUMNS = sql`id, public_id, org_id, user_id, uin_id, sys_role, status`;
const DEPARTMENT_COLUMNS = sql`id, public_id, org_id, parent_id, name, sort, status`;

export class PostgresOrganizationRepository implements OrganizationRepository {
  constructor(private readonly db: Db) {}

  async getOrganization(orgId: Id): Promise<Organization | undefined> {
    const result = await sql<OrganizationRow>`
      select ${ORGANIZATION_COLUMNS} from organizations where id = ${orgId}
    `.execute(this.db);
    return toOrganization(result.rows[0]);
  }

  async listOrganizationsForUser(userId: Id): Promise<Organization[]> {
    const result = await sql<OrganizationRow>`
      select o.id, o.public_id, o.name, o.status
      from organizations o
      join employees e on e.org_id = o.id
      where e.user_id = ${userId} and e.status = 'active' and o.status = 'active'
      order by o.id
    `.execute(this.db);
    return result.rows.map(toOrganization).filter((row): row is Organization => row !== undefined);
  }

  async createOrganization(name: string): Promise<Organization> {
    return withPublicIdRetry(async (publicId) => {
      const result = await sql<OrganizationRow>`
        insert into organizations (public_id, name) values (${publicId}, ${name})
        on conflict (public_id) do nothing
        returning ${ORGANIZATION_COLUMNS}
      `.execute(this.db);
      return toOrganization(result.rows[0]);
    });
  }

  async findEmployee(orgId: Id, userId: Id): Promise<Employee | undefined> {
    const result = await sql<EmployeeRow>`
      select ${EMPLOYEE_COLUMNS} from employees
      where org_id = ${orgId} and user_id = ${userId}
    `.execute(this.db);
    return toEmployee(result.rows[0]);
  }

  async listEmployees(orgId: Id): Promise<Employee[]> {
    const result = await sql<EmployeeRow>`
      select ${EMPLOYEE_COLUMNS} from employees where org_id = ${orgId} order by id
    `.execute(this.db);
    return result.rows.map(toEmployee).filter((row): row is Employee => row !== undefined);
  }

  async createEmployee(input: {
    orgId: Id;
    userId: Id;
    uinId: Id;
    sysRole: SysRole;
  }): Promise<Employee> {
    return withPublicIdRetry(async (publicId) => {
      const result = await sql<EmployeeRow>`
        insert into employees (public_id, org_id, user_id, uin_id, sys_role)
        values (${publicId}, ${input.orgId}, ${input.userId}, ${input.uinId}, ${input.sysRole})
        on conflict (public_id) do nothing
        returning ${EMPLOYEE_COLUMNS}
      `.execute(this.db);
      return toEmployee(result.rows[0]);
    });
  }

  async updateEmployee(id: Id, input: { sysRole?: SysRole; status?: string }): Promise<Employee> {
    const result = await sql<EmployeeRow>`
      update employees set
        sys_role = case when ${input.sysRole === undefined} then sys_role else ${input.sysRole ?? null} end,
        status = case when ${input.status === undefined} then status else ${input.status ?? null} end,
        updated_at = now()
      where id = ${id}
      returning ${EMPLOYEE_COLUMNS}
    `.execute(this.db);
    const employee = toEmployee(result.rows[0]);
    if (employee === undefined) {
      throw new Error("employee not found");
    }
    return employee;
  }

  async listDepartments(orgId: Id): Promise<Department[]> {
    const result = await sql<DepartmentRow>`
      select ${DEPARTMENT_COLUMNS} from departments
      where org_id = ${orgId} and status <> 'archived'
      order by sort, name
    `.execute(this.db);
    return result.rows.map(toDepartment).filter((row): row is Department => row !== undefined);
  }

  async createDepartment(input: {
    orgId: Id;
    parentId: Id | null;
    name: string;
    sort?: number;
  }): Promise<Department> {
    return withPublicIdRetry(async (publicId) => {
      const result = await sql<DepartmentRow>`
        insert into departments (public_id, org_id, parent_id, name, sort)
        values (${publicId}, ${input.orgId}, ${input.parentId}, ${input.name}, ${input.sort ?? 0})
        on conflict (public_id) do nothing
        returning ${DEPARTMENT_COLUMNS}
      `.execute(this.db);
      return toDepartment(result.rows[0]);
    });
  }

  async updateDepartment(
    id: Id,
    input: { name?: string; parentId?: Id | null; sort?: number },
  ): Promise<Department> {
    const result = await sql<DepartmentRow>`
      update departments set
        name = case when ${input.name === undefined} then name else ${input.name ?? null} end,
        parent_id = case when ${input.parentId === undefined} then parent_id else ${input.parentId ?? null} end,
        sort = case when ${input.sort === undefined} then sort else ${input.sort ?? null} end,
        updated_at = now()
      where id = ${id}
      returning ${DEPARTMENT_COLUMNS}
    `.execute(this.db);
    const department = toDepartment(result.rows[0]);
    if (department === undefined) {
      throw new Error("department not found");
    }
    return department;
  }

  async setEmployeeDepartments(employeeId: Id, departmentIds: Id[]): Promise<void> {
    await sql`delete from employee_departments where employee_id = ${employeeId}`.execute(this.db);
    for (const departmentId of departmentIds) {
      await sql`
        insert into employee_departments (employee_id, department_id)
        values (${employeeId}, ${departmentId})
        on conflict (employee_id, department_id) do nothing
      `.execute(this.db);
    }
  }

  async lockBootstrap(): Promise<void> {
    await sql`select pg_advisory_xact_lock(hashtext('v3_bootstrap'))`.execute(this.db);
  }

  async hasOrganizations(): Promise<boolean> {
    const result = await sql<{ present: boolean }>`
      select exists(select 1 from organizations) as present
    `.execute(this.db);
    return result.rows[0]?.present === true;
  }
}

function toOrganization(row: OrganizationRow | undefined): Organization | undefined {
  if (row === undefined) {
    return undefined;
  }
  return {
    id: Number(row.id),
    publicId: row.public_id,
    name: row.name,
    status: row.status,
  };
}

function toEmployee(row: EmployeeRow | undefined): Employee | undefined {
  if (row === undefined) {
    return undefined;
  }
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    userId: Number(row.user_id),
    uinId: Number(row.uin_id),
    sysRole: row.sys_role as SysRole,
    status: row.status,
  };
}

function toDepartment(row: DepartmentRow | undefined): Department | undefined {
  if (row === undefined) {
    return undefined;
  }
  return {
    id: Number(row.id),
    publicId: row.public_id,
    orgId: Number(row.org_id),
    parentId: row.parent_id === null ? null : Number(row.parent_id),
    name: row.name,
    sort: row.sort,
    status: row.status,
  };
}
