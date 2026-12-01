"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { useSuperAdmin } from "@/lib/superAdmin";

const links = [
  ["/super-admin/dashboard", "Dashboard", "contractors.read"],
  ["/super-admin/analytics", "Analytics", "contractors.read"],
  ["/super-admin/contractors", "Contractors", "contractors.read"],
  ["/super-admin/users", "Users", "users.read"],
  ["/super-admin/projects", "Projects", "projects.read"],
  ["/super-admin/measurements", "Measurements", "measurements.read"],
  ["/super-admin/payments", "Payment records", "payments.read"],
  ["/super-admin/subscriptions", "Subscriptions", "platform_settings.manage"],
  ["/super-admin/integrations", "Integrations", "integrations.read"],
  ["/super-admin/administrators", "Administrators", "platform_admins.manage"],
  ["/super-admin/support-access", "Support access", "contractor_support_access.request"],
  ["/super-admin/audit-logs", "Audit logs", "audit_logs.read"],
  ["/super-admin/settings", "Platform settings", "platform_settings.manage"],
] as const;

export function SuperAdminFrame({ children }: { children: ReactNode }) {
  const { status, stage, admin, logout, can, supportScope, setSupportScope } = useSuperAdmin();
  const pathname = usePathname();
  const router = useRouter();
  useEffect(() => {
    if (status === "anonymous") router.replace("/super-admin/login");
    else if (status === "pending") router.replace("/super-admin/mfa");
  }, [status, stage, router]);
  if (status !== "authenticated" || !admin) return <main className="mx-auto max-w-5xl p-8"><p className="text-mist">Loading secure platform workspace…</p></main>;
  return <div className="min-h-screen bg-slate-100 text-slate-900 md:flex">
    <aside className="w-full shrink-0 bg-ink-950 p-4 text-white md:min-h-screen md:w-64 md:p-5">
      <Link href="/super-admin/dashboard" className="flex items-center gap-3 rounded-xl p-2 font-bold"><span className="grid size-10 place-items-center rounded-xl bg-sky text-ink-950">R</span><span>ROOFORA <small className="block font-medium text-slate-300">Platform Console</small></span></Link>
      <nav aria-label="Platform administration" className="mt-6 grid grid-cols-2 gap-1 md:grid-cols-1">{links.filter(([, , permission]) => can(permission)).map(([href, label]) => <Link key={href} href={href} aria-current={pathname === href ? "page" : undefined} className={`rounded-lg px-3 py-2 text-sm transition ${pathname === href ? "bg-sky text-ink-950" : "text-slate-200 hover:bg-white/10"}`}>{label}</Link>)}</nav>
      <div className="mt-6 border-t border-white/15 pt-4 text-sm"><p className="font-semibold">{admin.name}</p><p className="text-slate-300">{admin.role.replaceAll("_", " ")}</p><button onClick={() => void logout()} className="mt-3 rounded-md border border-white/25 px-3 py-2 hover:bg-white/10">Sign out</button></div>
    </aside>
    <main className="min-w-0 flex-1 p-4 sm:p-7 lg:p-10"><div className="mx-auto max-w-7xl">{supportScope && <div role="status" className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-amber-400 bg-amber-50 p-4 text-amber-950"><p><strong>Read-only support scope:</strong> {supportScope.companyName} · expires {new Date(supportScope.expiresAt).toLocaleString("en-IN")}</p><button className="rounded border border-amber-800 px-3 py-1.5 text-sm font-semibold" onClick={() => setSupportScope(null)}>Clear scope</button></div>}{children}</div></main>
  </div>;
}

export function SuperAdminPage({ children }: { children: ReactNode }) { return <SuperAdminFrame>{children}</SuperAdminFrame>; }
