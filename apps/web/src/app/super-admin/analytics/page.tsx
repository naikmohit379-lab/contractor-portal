"use client";

import { useCallback, useEffect, useState } from "react";
import { SuperAdminPage } from "@/components/super-admin/Frame";
import { useSuperAdmin } from "@/lib/superAdmin";

type AnalyticsData = {
  generatedAt: string;
  counts: { contractors: number; users: number; projects: number };
  measurements: { total: number; byStatus: Record<string, number> };
};

export default function PlatformAnalyticsPage() {
  const { api } = useSuperAdmin();
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setError("");
    try {
      setData(await api<AnalyticsData>("/dashboard"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Analytics are unavailable");
    }
  }, [api]);
  useEffect(() => { void load(); }, [load]);

  return <SuperAdminPage>
    <header>
      <p className="text-xs font-bold uppercase tracking-widest text-emerald-700">Aggregate reporting</p>
      <h1 className="mt-1 text-3xl font-bold">Analytics</h1>
      <p className="mt-2 text-slate-600">Live platform totals only. Contractor-identifiable records require approved, scoped support access.</p>
    </header>
    {error && <div role="alert" className="mt-5 rounded-xl bg-red-50 p-4 text-red-800">{error}<button onClick={() => void load()} className="ml-3 underline">Retry</button></div>}
    {!data && !error && <p className="mt-6 rounded-xl bg-white p-6 text-slate-600">Loading aggregate analytics…</p>}
    {data && <>
      <section aria-label="Current aggregate totals" className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[["Contractors", data.counts.contractors], ["Registered users", data.counts.users], ["Projects", data.counts.projects], ["Measurement reports", data.measurements.total]].map(([label, value]) =>
          <article key={String(label)} className="rounded-xl border bg-white p-5"><h2 className="text-sm text-slate-600">{label}</h2><p className="mt-2 text-3xl font-bold">{value}</p></article>
        )}
      </section>
      <section className="mt-6 rounded-xl border bg-white p-5">
        <h2 className="text-lg font-bold">Measurement reports by status</h2>
        {Object.keys(data.measurements.byStatus).length ? <dl className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {Object.entries(data.measurements.byStatus).map(([status, count]) => <div key={status} className="flex justify-between rounded-lg bg-slate-50 p-3"><dt className="capitalize">{status.replaceAll("_", " ")}</dt><dd className="font-semibold">{count}</dd></div>)}
        </dl> : <p className="mt-3 text-sm text-slate-600">No measurement reports are recorded.</p>}
      </section>
      <p className="mt-4 text-xs text-slate-500">Generated {new Date(data.generatedAt).toLocaleString("en-IN")}. No platform revenue, subscriptions, or contractor payment totals are inferred.</p>
    </>}
  </SuperAdminPage>;
}
