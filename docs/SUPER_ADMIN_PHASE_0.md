# Roofora Platform Super Admin — Phase 0 Architecture Audit

**Audit date:** 2026-11-18
**Status:** Phase 0 audit complete. This is a historical record of the pre-implementation state; the later Phase 1 work is tracked in [Super Admin Phase 1](SUPER_ADMIN_PHASE_1.md).
**Scope:** Repository inspection and architecture proposal only. This document does not approve individual access rights, cross-company data access, or implementation of Phase 1.

## Executive assessment

The repository is a pnpm/Turborepo monorepo using Next.js App Router, Express, TypeScript, MongoDB/Mongoose, and a shared permissions package. It already has a company-level Admin Panel. It does not have a Roofora-wide identity, role, route namespace, or data-access layer.

The existing `User` is a contractor-company user, belongs to exactly one company, and has a globally unique email. Current roles are `owner`, `admin`, `estimator`, `pm`, `billing`, `operations`, and `readonly`. The `user:manage` permission grants access to company administration; it is not a platform-admin permission.

All normal company data models use `tenancyPlugin`, which injects the request's `companyId` into reads and writes and fails if there is no tenant context. The existing admin API is mounted at `/api/v1/admin` and its router applies both `requireAuth` and `requirePermission("user:manage")`; overview queries therefore remain scoped to the signed-in company. The existing web route is `/admin` inside the contractor portal and explicitly presents that company's overview.

Therefore, the Super Admin should be a separate internal administration system. It must preserve the existing `/admin` experience and must not add a `platform_admin` value to contractor roles as the only security boundary. Platform-wide data access needs a deliberately narrow, separately authenticated and audited server path.

## Repository areas inspected

- `apps/web`: App Router pages, shared portal shell/navigation, client API/auth helpers, and current company Admin Panel.
- `apps/api`: Express app and route mounts, JWT/session auth, role checks, tenant context/plugin, audit helper, and admin/auth/job/payment/measurement/document/team/operations/report routes.
- `apps/api/src/models`: company, user, job, estimate, payment, measurement, audit, document, supplier/order, task, waiver, refresh token, invite, and related schemas.
- `packages/shared`: contractor roles/permissions, validation schemas, payment/measurement/workflow types and tests.
- `packages/estimate-engine`: existing estimate calculation and supporting material/price/template/totals modules; no platform-admin domain.
- `.github/workflows` and package scripts: CI runs typecheck, shared and estimate-engine tests, API tests, build, and browser tests. Root scripts expose lint, typecheck, test, and build; the web lint script is `next lint` and the PRD records that no ESLint config was available in a prior check.

No source code, schema, environment setting, database, or deployment was changed for this audit. The pre-existing untracked `deploy/razorpay-webhook-relay/` directory was left untouched.

## Current architecture findings

### Identity, company membership, and sessions

- `Company` is the contractor tenant. It has a name, slug, a `plan` string defaulting to `trial`, and company market/payment settings.
- `User` has a required `companyId` added by `tenancyPlugin`, a required password hash, one contractor role, active/invited/disabled status, and `lastLoginAt`.
- User email is globally unique. Sign-up creates a company and its first `owner`; accepting an invite creates a company-scoped user. There is no multi-company membership model.
- Contractor access and refresh tokens carry user ID, company ID, and contractor role. Refresh tokens are hashed and tied to a company; refresh checks that the user remains active.
- `requireAuth` verifies the JWT and places its `cid`, `sub`, and `role` into request context. It does not fetch the current user record for every access-token request. A new privileged guard must not trust a frontend role or a stale JWT claim; current admin status, session revocation/deactivation, and token audience must be checked server-side.
- Existing authentication routes are under `/api/v1/auth` and include register, login, refresh, logout, forgot/reset password, invite acceptance, and `/me`. There is no platform-admin login, bootstrap, MFA, or platform session model.

### Roles and contractor Admin Panel

- Shared roles and permission mappings are in `packages/shared/src/permissions.ts`; there is no `platform_admin` or `platform_super_admin` role.
- The frontend displays the contractor Admin Panel when the signed-in user has `user:manage`.
- The page `/admin` is read-only company triage, with links to existing company workspaces. It is not a cross-company management console.
- API router `apps/api/src/services/admin/admin.routes.ts` currently provides company-scoped Razorpay Test configuration, company settings, and `/overview`. All are behind the company user/permission guard.

### Tenant isolation and data access

- `apps/api/src/core/tenancyPlugin.ts` adds required `companyId` and scopes model reads, updates, deletes, counts, and aggregations to the current request context. Missing context fails loudly unless an explicit `skipTenant` option is used for limited pre-authentication flows.
- Company business records such as `Job`, `Estimate`, `Payment`, `Refund`, `MeasurementReport`, `AuditLog`, `Document`, `PurchaseOrder`, `OperationsTask`, `Supplier`, `Waiver`, and related records use this plugin.
- This is an important isolation control. A platform feature cannot safely obtain global visibility by disabling the plugin broadly or by reusing existing tenant APIs with a caller-controlled company ID.
- A platform read service should take a verified platform principal, apply explicit resource/company filters, project only fields needed by the page, paginate, and record access. Cross-tenant writes should be separately designed and narrowly authorized.

### Existing records reusable for read-only platform views

| Platform area proposed in the pasted plan | Existing data and readiness |
| --- | --- |
| Contractor directory | `Company` exists with name, slug, plan string, settings, and timestamps. No verification/suspension lifecycle fields were found in this model. |
| Users | `User` exists with company, role, status, and last login. It has no platform-user role or multi-company membership. |
| Projects/jobs | `Job` exists with company scope, job type/stage, customer/property snapshot, assignees, and timestamps. Existing U.S. records/settings must remain unchanged. |
| Estimates/quotations | `Estimate` and `packages/estimate-engine` exist and are company scoped. |
| Payments/refunds | `Payment`, `PaymentMilestone`, `Refund`, and `LedgerEntry` exist and are company scoped. Contractor-owned Razorpay collections go directly to contractors; they are not Roofora revenue. Razorpay Test support exists, but subscriptions/platform billing are not implemented. |
| Roof measurements | `MeasurementReport` is company scoped and stores provider, status, provider IDs, result metadata, errors, and optional private PDF metadata. RoofV service and queued refresh exist. Dashboard monitoring must not trigger a paid order or reveal provider credentials. |
| Integrations | Razorpay Test credentials/settings are per company and encrypted fields are excluded by default. RoofV and email configuration are server-side environment/provider concerns. There is no normalized platform-wide integration health registry or complete historical health-check model. |
| Audit | Existing `AuditLog` is company scoped and records company user actions. It is not a global platform-admin audit log and must not be reused by cross-company operations without a separate design. |
| Subscriptions | Only `Company.plan` as a string defaulting to `trial` was found. No subscription, invoice, entitlement, plan-history, or conversion model/API exists. Show “not configured” until actual billing data exists. |
| Support | No support-ticket model, API route, or support workflow was found in the inspected API models/routes. Add only after its lifecycle and data-retention requirements are defined. |
| Platform settings | Company settings already exist and must remain company scoped. There is no separate global platform settings store. |

### API and web integration points

- Express mounts route groups in `apps/api/src/app.ts` beneath `/api/v1`. Company admin is `/api/v1/admin`; auth is `/api/v1/auth`; jobs, measurements, payments, team, operations, reports, suppliers, and documents each have existing company routes.
- Recommended future platform API namespace: `/api/v1/super-admin/...`, mounted separately from `/admin` and guarded before handlers by a dedicated platform session and permission check. The pasted resource-specific route list can be introduced incrementally; Phase 1 should not scaffold endpoints for unsupported subscription/support/settings data.
- Recommended future web namespace: `/super-admin/login` and `/super-admin/...`, outside the contractor portal shell. A separate App Router route group/layout can preserve the existing `/admin` page and styling.
- Existing request validation uses Zod; existing response errors and logging live in the shared Express app/core.

## Proposed Phase 1 foundation (not implemented)

1. **Separate platform identity:** Prefer a dedicated `PlatformAdmin` identity/session model rather than adding platform roles to the contractor `User`. This avoids conflating an employee identity with a contractor tenant, avoids weakening required `companyId`, and prevents one contractor email from becoming an accidental privileged identity. If product requirements require one email identity across both systems, decide that explicitly before schema design.
2. **Separate authentication boundary:** Use dedicated platform login/session endpoints and cookie/token audience (for example, `roofora-platform-admin`), server-side current-account/status/role checks on each privileged request, strong rate limiting, secure cookie settings, and MFA. No public registration; bootstrap must be environment-controlled, one-time/idempotent, and never reset an existing administrator password.
3. **Default-deny authorization:** Use explicit platform permissions and server-only checks. Contractor JWTs, `owner`, and `admin` must receive 403/404 from every Super Admin API. Do not accept a role or company scope from the browser as proof of authority.
4. **Explicit audited data services:** Keep normal tenant-scoped models intact. Add platform query services that require a verified platform principal and explicit company/resource scope. Prefer read-only first, with pagination and safe field projections. Do not expose password hashes, refresh/reset tokens, provider secrets, or full sensitive payment credentials.
5. **Separate platform audit trail:** Add append-only platform audit records for login, sensitive record access where policy requires, and every privileged change. Each should identify admin, action, target company/resource, timestamp, reason where applicable, and sanitized request metadata. Keep these separate from company audit logs; deny update/delete paths and restrict database credentials/operations accordingly.
6. **Keep absent domains honest:** Build dashboards only from existing records and actual aggregates. Do not fabricate revenue, subscriptions, support tickets, verification status, or integration health. Model those separately only after business rules are approved.
7. **Contractor visibility and emergency policy:** Before any cross-company editing or support impersonation, decide customer/company notice, request reason, time-limited elevation, sensitive actions requiring a second approver, and emergency/break-glass handling. Avoid impersonation in the first release unless its purpose, banner, audit, and restrictions are agreed.

## Risks and open decisions before Phase 1

The pasted plan describes broad platform-wide control but does not define its boundaries. These are blocking product/security decisions, not implementation details to guess:

1. **Who is an admin?** One named operator or multiple individual accounts? Recommend individually accountable allowlisted staff accounts, no shared email/password.
2. **Authentication strength:** Require MFA (recommended) and decide recovery/session duration. Password-only access is not appropriate for all-company data.
3. **Default access:** Read-only across companies, with audited and time-limited elevation for edits (recommended), or unrestricted direct access?
4. **Exact operations:** Can staff view/edit customer/job records, team access, estimates, documents, payments/refunds, provider settings, or company status? Define deletion, exports, credential changes, and payment/refund boundaries explicitly.
5. **Company transparency:** Can each contractor Owner see admin access history or receive notice? Define routine support access versus emergency access.
6. **Audit policy:** Which reads are logged, retention period, reason requirements, who can inspect logs, and what database controls ensure append-only behavior?
7. **Data domains:** Approve actual contractor verification fields/statuses, subscription plans/billing source, support-ticket lifecycle, and integration health signals before designing their models and KPIs.
8. **Cross-identity policy:** Can an email belong to both a contractor account and platform staff identity? Current contractor emails are globally unique and contractor users are tied to one company.
9. **Scope:** The pasted plan lists a large suite. Agree on a read-only first milestone (recommended: secure login, dashboard, paginated contractor/user/job/measurement visibility, audit) before company/user mutation controls.

## Phase 0 completion checklist

- [x] Confirm branch, commit, and working tree before inspection.
- [x] Inspect current authentication, JWT claims, role/permission map, and tenant isolation.
- [x] Inspect company/user/job/payment/measurement/audit models and available service routes.
- [x] Inspect web routing and current company Admin Panel.
- [x] Inspect shared and estimate-engine scope plus root/API/web scripts and CI workflow.
- [x] Record the proposed architecture, reuse opportunities, missing domains, security constraints, and decisions required.
- [x] Preserve the pre-existing untracked `deploy/razorpay-webhook-relay/` directory.
- [x] Make no code, database, configuration, commit, push, or deployment changes.

**Phase 0 result:** Complete. Phase 1 must wait until the access, authentication, audit, and domain-boundary decisions above are approved. No test suite was run because this phase changed documentation only.
