export const PLATFORM_ROLES = ["platform_super_admin", "platform_admin", "support_admin"] as const;
export type PlatformRole = (typeof PLATFORM_ROLES)[number];

export const PLATFORM_PERMISSIONS = [
  "contractors.read", "contractors.update", "contractors.suspend", "contractors.verify",
  "users.read", "users.manage", "projects.read", "measurements.read", "payments.read",
  "integrations.read", "integrations.manage", "audit_logs.read", "platform_admins.manage",
  "platform_settings.manage", "support_tickets.manage", "contractor_support_access.request",
  "contractor_support_access.approve", "staff_access_history.read",
] as const;
export type PlatformPermission = (typeof PLATFORM_PERMISSIONS)[number];

// The Phase 1 contractor access policy is read-only for every platform role,
// including the Super Admin. Keep these permissions reserved so a future route
// cannot accidentally make contractor mutations available through the root-role
// permission bypass below.
const NON_GRANTABLE_CONTRACTOR_PERMISSIONS = new Set<PlatformPermission>([
  "contractors.update",
  "contractors.suspend",
  "contractors.verify",
]);

// Only permissions backed by current, audited API routes can be assigned to delegated admins.
// Mutation and support-ticket permissions remain reserved until their workflows are implemented.
const ASSIGNABLE_PLATFORM_ADMIN_PERMISSIONS: PlatformPermission[] = [
  "contractors.read", "users.read", "projects.read", "measurements.read", "payments.read",
  "integrations.read", "audit_logs.read", "contractor_support_access.request",
];
const ASSIGNABLE_SUPPORT_ADMIN_PERMISSIONS: PlatformPermission[] = ["contractors.read", "contractor_support_access.request"];

export function hasPlatformPermission(input: { role: PlatformRole; permissions: string[] }, permission: PlatformPermission) {
  if (NON_GRANTABLE_CONTRACTOR_PERMISSIONS.has(permission)) return false;
  return input.role === "platform_super_admin" || (permissionAllowedForRole(input.role, permission) && input.permissions.includes(permission));
}

export function permissionAllowedForRole(role: PlatformRole, permission: PlatformPermission) {
  if (NON_GRANTABLE_CONTRACTOR_PERMISSIONS.has(permission)) return false;
  return role === "platform_super_admin" || (role === "platform_admin" && ASSIGNABLE_PLATFORM_ADMIN_PERMISSIONS.includes(permission)) || (role === "support_admin" && ASSIGNABLE_SUPPORT_ADMIN_PERMISSIONS.includes(permission));
}

export const SUPPORT_SESSION_PERMISSIONS = ["company.read", "jobs.read", "users.read", "measurements.read", "payments.read", "documents.read"] as const;
export type SupportSessionPermission = (typeof SUPPORT_SESSION_PERMISSIONS)[number];

export function platformPermissionForSupport(permission: SupportSessionPermission): PlatformPermission {
  switch (permission) {
    case "jobs.read": return "projects.read";
    case "users.read": return "users.read";
    case "measurements.read": return "measurements.read";
    case "payments.read": return "payments.read";
    case "documents.read": return "contractor_support_access.request";
    case "company.read": return "contractors.read";
  }
}
