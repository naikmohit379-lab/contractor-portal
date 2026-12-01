import { Schema, Types } from "mongoose";
import { getContext } from "./context";

// Mongoose cannot infer fields added by schema plugins, so expose the tenant field
// on hydrated documents as well as adding it to the runtime schema below.
declare module "mongoose" {
  interface Document<T = Types.ObjectId, TQueryHelpers = any, DocType = any, TVirtuals = Record<string, any>, TSchemaOptions = {}> {
    companyId: Types.ObjectId;
  }
}

const QUERY_OPS = [
  "find",
  "findOne",
  "findOneAndUpdate",
  "findOneAndDelete",
  "updateOne",
  "updateMany",
  "deleteOne",
  "deleteMany",
  "countDocuments",
] as const;

const TENANT_BYPASS_APPROVED = "__rooforaTenantBypassApproved";

/** Use only at reviewed server call sites that must operate outside request tenant context. */
export function tenantBypassOptions() {
  return { skipTenant: true, [TENANT_BYPASS_APPROVED]: true };
}

export function assertTenantBypassApproved(options: any) {
  if (options?.skipTenant && options[TENANT_BYPASS_APPROVED] !== true) {
    throw new Error("Tenant bypass must use tenantBypassOptions at an approved server call site");
  }
}

export function hasExplicitCompanyScope(match: any) {
  const scope = match?.companyId;
  if (typeof scope === "string") return scope.length > 0;
  if (scope && typeof scope === "object") {
    if (scope.$eq != null) return true;
    if (Array.isArray(scope.$in)) return true; // an empty list intentionally scopes to no companies
  }
  return false;
}

/**
 * Adds companyId to a schema and forces every read/write to be scoped to the current tenant.
 * - Inside an authenticated request: companyId is injected automatically.
 * - Outside a request (login, workers): reviewed call sites must opt out through
 *   .setOptions(tenantBypassOptions()), otherwise a missing scope fails loudly.
 */
export function tenancyPlugin(schema: Schema) {
  schema.add({ companyId: { type: Schema.Types.ObjectId, ref: "Company", required: true, index: true } });

  for (const op of QUERY_OPS) {
    schema.pre(op, function (this: any) {
      const options = this.getOptions?.();
      if (options?.skipTenant) {
        assertTenantBypassApproved(options);
        return;
      }
      const ctx = getContext();
      if (!ctx) throw new Error(`Tenant context missing for ${op} on ${this.model?.modelName}`);
      this.where({ companyId: ctx.companyId });
    });
  }

  schema.pre("aggregate", function (this: any) {
    if (this.options?.skipTenant) {
      assertTenantBypassApproved(this.options);
      const firstMatch = this.pipeline()?.[0]?.$match;
      if (!hasExplicitCompanyScope(firstMatch)) throw new Error("Tenant bypass requires an explicit companyId match in the first aggregate stage");
      return;
    }
    const ctx = getContext();
    if (!ctx) throw new Error("Tenant context missing for aggregate");
    this.pipeline().unshift({ $match: { companyId: new Types.ObjectId(ctx.companyId) } });
  });

  schema.pre("validate", function (this: any) {
    const ctx = getContext();
    if (!this.companyId && ctx) this.companyId = ctx.companyId;
  });
}
