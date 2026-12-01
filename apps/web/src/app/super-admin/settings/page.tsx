"use client";

import { useEffect, useState } from "react";
import { SuperAdminPage } from "@/components/super-admin/Frame";
import { useSuperAdmin } from "@/lib/superAdmin";
type PlatformSettings = { settings: Record<string, string | number | boolean | string[]>; note: string };
export default function PlatformSettingsPage() {
  const { api } = useSuperAdmin(); const [data, setData] = useState<PlatformSettings>(); const [error, setError] = useState("");
  useEffect(() => { void api<PlatformSettings>("/settings").then(setData).catch((e) => setError(e instanceof Error ? e.message : "Could not load platform settings")); }, [api]);
  return <SuperAdminPage><h1 className="text-3xl font-bold">Platform settings</h1><p className="mt-2 text-slate-600">Read-only defaults for the India-first product. This page does not change company-specific preferences.</p>{error && <p role="alert" className="mt-4 rounded bg-red-50 p-4 text-red-800">{error}</p>}{data && <><div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{Object.entries(data.settings).map(([k, v]) => <article key={k} className="rounded-xl border bg-white p-4"><p className="text-sm capitalize text-slate-500">{k.replace(/[A-Z]/g, (m) => ` ${m.toLowerCase()}`)}</p><p className="mt-2 font-semibold">{Array.isArray(v) ? v.join(", ") : String(v)}</p></article>)}</div><p className="mt-4 rounded-lg bg-amber-50 p-4 text-sm text-amber-950">{data.note}</p></>}</SuperAdminPage>;
}
