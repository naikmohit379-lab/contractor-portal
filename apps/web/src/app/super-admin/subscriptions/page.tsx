"use client";

import { useEffect, useState } from "react";
import { SuperAdminPage } from "@/components/super-admin/Frame";
import { useSuperAdmin } from "@/lib/superAdmin";

type SubscriptionStatus = { status: "not_configured"; available: false; note: string };

export default function PlatformSubscriptionsPage() {
  const { api } = useSuperAdmin();
  const [data, setData] = useState<SubscriptionStatus | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    void api<SubscriptionStatus>("/subscriptions").then(setData).catch((cause) => setError(cause instanceof Error ? cause.message : "Subscription status is unavailable"));
  }, [api]);

  return <SuperAdminPage>
    <header>
      <p className="text-xs font-bold uppercase tracking-widest text-emerald-700">Platform billing</p>
      <h1 className="mt-1 text-3xl font-bold">Subscriptions</h1>
      <p className="mt-2 text-slate-600">This view reports the actual platform billing configuration.</p>
    </header>
    {error && <p role="alert" className="mt-5 rounded-xl bg-red-50 p-4 text-red-800">{error}</p>}
    {!data && !error && <p className="mt-6 rounded-xl bg-white p-6 text-slate-600">Checking subscription capability…</p>}
    {data && <section className="mt-6 rounded-xl border border-amber-200 bg-amber-50 p-5 text-amber-950">
      <h2 className="text-lg font-bold">Not configured</h2>
      <p className="mt-2">{data.note}</p>
      <p className="mt-3 text-sm">Status: <strong>{data.status.replaceAll("_", " ")}</strong></p>
    </section>}
  </SuperAdminPage>;
}
