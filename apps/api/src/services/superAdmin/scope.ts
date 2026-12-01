import { AppError } from "../../core/errors";
import type { PlatformPrincipal } from "./platformAuth";

/** Platform Admin queries are constrained to explicitly assigned contractor IDs. */
export function companyScope(principal: PlatformPrincipal, companyId?: string, field = "companyId") {
  if (principal.role === "platform_super_admin") return companyId ? { [field]: companyId } : {};
  if (companyId && !principal.authorizedCompanyIds.includes(companyId)) {
    throw new AppError(403, "contractor_out_of_scope", "This administrator is not assigned to that contractor");
  }
  return companyId ? { [field]: companyId } : { [field]: { $in: principal.authorizedCompanyIds } };
}
