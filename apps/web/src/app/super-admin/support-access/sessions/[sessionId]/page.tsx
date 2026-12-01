"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { SuperAdminPage } from "@/components/super-admin/Frame";
import { useSuperAdmin } from "@/lib/superAdmin";
type SupportOverview = {
  mode: "read_only"; reason: string; expiresAt: string;
  contractor: { id: string; name: string; slug: string };
  projects: { id: string; jobNumber: string; customerName?: string; address: string; type: string; stage: string }[];
  users: { id: string; name: string; role: string; status: string; lastLoginAt?: string }[];
  documents?: { id: string; filename: string; kind: string; sizeBytes: number; createdAt: string }[];
};
export default function SupportSessionPage() {
  const params = useParams<{ sessionId: string }>(); const { api, setSupportScope } = useSuperAdmin(); const [data, setData] = useState<SupportOverview>(); const [error, setError] = useState("");
  useEffect(() => { void api<SupportOverview>(`/support-access/sessions/${params.sessionId}/overview`).then((result) => { setData(result); setSupportScope({ sessionId: params.sessionId, companyId: result.contractor.id, companyName: result.contractor.name, expiresAt: result.expiresAt }); }).catch((e) => { setSupportScope(null); setError(e instanceof Error ? e.message : "Could not load support session"); }); }, [api, params.sessionId, setSupportScope]);
  return <SuperAdminPage><div className="rounded-xl border-2 border-amber-400 bg-amber-50 p-4"><p className="font-bold text-amber-950">Read-only support session</p><p className="mt-1 text-sm">This access is restricted to one contractor and automatically expires at the time shown. Financial edits, credentials, and mutations are unavailable.</p></div>{error && <p role="alert" className="mt-4 rounded-lg bg-red-50 p-4 text-red-800">{error} <Link href="/super-admin/support-access" className="underline">Back to support access</Link></p>}{data && <><header className="mt-5"><p className="text-xs font-bold uppercase tracking-widest text-emerald-700">{data.contractor.slug}</p><h1 className="mt-1 text-3xl font-bold">{data.contractor.name}</h1><p className="mt-2 text-slate-600">Reason: {data.reason} · Expires {new Date(data.expiresAt).toLocaleString("en-IN")}</p></header><section className="mt-5 rounded-xl border bg-white p-5"><h2 className="text-lg font-bold">Projects</h2>{data.projects.length ? <ul className="mt-3 divide-y">{data.projects.map((p) => <li key={p.id} className="py-3"><strong>{p.jobNumber}</strong> · {p.customerName} · {p.address}<small className="block text-slate-500">{p.type} · {p.stage}</small></li>)}</ul> : <p className="mt-2 text-sm text-slate-600">Project summary access was not requested.</p>}</section><section className="mt-4 rounded-xl border bg-white p-5"><h2 className="text-lg font-bold">Team directory</h2>{data.users.length ? <ul className="mt-3 divide-y">{data.users.map((u) => <li key={u.id} className="py-2">{u.name} · {u.role} · {u.status} · last login {u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString("en-IN") : "not recorded"}</li>)}</ul> : <p className="mt-2 text-sm text-slate-600">Team directory access was not requested.</p>}</section><section className="mt-4 rounded-xl border bg-white p-5"><h2 className="text-lg font-bold">Document metadata</h2>{data.documents?.length ? <ul className="mt-3 divide-y">{data.documents.map((d) => <li key={d.id} className="py-2">{d.filename} · {d.kind} · {d.sizeBytes} bytes · {new Date(d.createdAt).toLocaleString("en-IN")}</li>)}</ul> : <p className="mt-2 text-sm text-slate-600">No document metadata was requested or available. File contents are not accessible in this phase.</p>}</section></>}</SuperAdminPage>;
}
