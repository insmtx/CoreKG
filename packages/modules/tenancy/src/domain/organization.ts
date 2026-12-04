import type { Id } from "@corekg/shared";

export type SysRole = "sys_admin" | "sys_employee" | "sys_teacher" | "sys_student";

export interface Organization {
  id: Id;
  publicId: string;
  name: string;
  status: string;
}

/** Organization membership. Authorization roles stay in the permission module. */
export interface Employee {
  id: Id;
  publicId: string;
  orgId: Id;
  userId: Id;
  uinId: Id;
  sysRole: SysRole;
  status: string;
}

export interface Department {
  id: Id;
  publicId: string;
  orgId: Id;
  parentId: Id | null;
  name: string;
  sort: number;
  status: string;
}
