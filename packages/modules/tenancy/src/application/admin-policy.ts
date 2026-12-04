import { AppError } from "@corekg/framework";
import type { Principal } from "../domain/auth.js";

/** Temporary until the permission module lands: employee sys_role decides admin. */
export function requireSysAdmin(principal: Principal): void {
  if (principal.sysRole !== "sys_admin") {
    throw new AppError("permission_denied", 403, "permission_denied");
  }
}
