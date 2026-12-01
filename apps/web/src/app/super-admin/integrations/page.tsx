"use client";

import { useEffect, useState } from "react";
import { SuperAdminPage } from "@/components/super-admin/Frame";
import { useSuperAdmin } from "@/lib/superAdmin";
type IntegrationStatus = { id: string; name: string; configured: boolean; enabled: boolean; health: string; configuredContractorAccounts?: number | null };
export default function IntegrationsPage() {
  const { api } = useSuperAdmin();
  const [items, setItems] = useState<IntegrationStatus[]>([]); const [note, setNote] = useState(""); const [error, setError] = useState("");
  useEffect(() => { void api<{ items: IntegrationStatus[]; note: string }>("/integrations").then((d) => { setItems(d.items); setNote(d.note); }).catch((e) => setError(e instanceof Error ? e.message : "Could not load integrations")); }, [api]);
  return <SuperAdminPage><h1 className="text-3xl font-bold">Integrations</h1><p className="mt-2 text-slate-600">Configuration indicators only. This screen never returns credentials or triggers provider calls.</p>{error && <p role="alert" className="mt-4 rounded-lg bg-red-50 p-4 text-red-800">{error}</p>}<div className="mt-6 grid gap-4 md:grid-cols-2">{items.map((item) => <article key={item.id} className="rounded-xl border bg-white p-5"><div className="flex items-start justify-between"><h2 className="text-lg font-bold">{item.name}</h2><span className={`rounded-full px-3 py-1 text-xs font-semibold ${item.configured ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-900"}`}>{item.configured ? "Configured" : "Not configured"}</span></div><p className="mt-3 text-sm">Feature enabled: <strong>{item.enabled ? "Yes" : "No"}</strong></p><p className="mt-1 text-sm">Health: <strong>{item.health}</strong></p>{item.configuredContractorAccounts != null && <p className="mt-1 text-sm">Contractor accounts connected: {item.configuredContractorAccounts}</p>}</article>)}</div><p className="mt-5 text-xs text-slate-500">{note}</p></SuperAdminPage>;
}
