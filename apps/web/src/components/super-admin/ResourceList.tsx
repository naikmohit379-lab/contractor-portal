"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { SuperAdminPage } from "@/components/super-admin/Frame";
import { useSuperAdmin } from "@/lib/superAdmin";

type Column = { label: string; key: string };
type ResourceRecord = Record<string, unknown>;
export function ResourceList({ title, endpoint, columns, searchPlaceholder = "Search" }: { title: string; endpoint: string; columns: Column[]; searchPlaceholder?: string }) {
  const { api } = useSuperAdmin();
  const [items, setItems] = useState<ResourceRecord[]>([]);
  const [page, setPage] = useState(1);
  const [pageSize] = useState(25);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    setLoading(true); setError("");
    try { const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize), ...(term ? { search: term } : {}) }); const result = await api<{ items: ResourceRecord[]; total: number }>(`${endpoint}?${query}`); setItems(result.items); setTotal(result.total); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not load records"); }
    finally { setLoading(false); }
  }, [api, endpoint, page, pageSize, term]);
  useEffect(() => { void load(); }, [load]);
  function submit(event: FormEvent) { event.preventDefault(); setPage(1); setTerm(search.trim()); }
  const value = (item: ResourceRecord, key: string) => {
    const raw = key.split(".").reduce<unknown>((acc, part) => acc !== null && typeof acc === "object" && part in acc ? (acc as ResourceRecord)[part] : undefined, item);
    if (raw == null || raw === "") return "—";
    if (typeof raw === "object") return JSON.stringify(raw);
    if (key.endsWith("At") && (typeof raw === "string" || typeof raw === "number")) return new Date(raw).toLocaleString("en-IN");
    return String(raw).replaceAll("_", " ");
  };
  return <SuperAdminPage><header><p className="text-xs font-bold uppercase tracking-widest text-emerald-700">Platform monitoring</p><h1 className="mt-1 text-3xl font-bold">{title}</h1><p className="mt-2 text-slate-600">Paginated records from the existing Roofora data. This view does not change contractor records.</p></header><form onSubmit={submit} className="mt-6 flex gap-2"><input className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white p-3" aria-label={searchPlaceholder} placeholder={searchPlaceholder} value={search} onChange={(e) => setSearch(e.target.value)} /><button className="rounded-lg bg-ink-900 px-5 font-semibold text-white">Search</button></form>{error && <div role="alert" className="mt-4 rounded-xl bg-red-50 p-4 text-red-800">{error}<button onClick={() => void load()} className="ml-3 underline">Retry</button></div>}<div className="mt-4 overflow-x-auto rounded-xl border border-slate-200 bg-white"><table className="w-full min-w-[780px] text-left text-sm"><thead className="bg-slate-50 text-xs uppercase text-slate-600"><tr>{columns.map((col) => <th key={col.key} className="px-4 py-3">{col.label}</th>)}</tr></thead><tbody className="divide-y">{items.map((item) => <tr key={String(item.id ?? "")} className="hover:bg-slate-50">{columns.map((col) => <td key={col.key} className="max-w-[360px] truncate px-4 py-3">{value(item, col.key)}</td>)}</tr>)}</tbody></table>{!loading && items.length === 0 && !error && <p className="p-8 text-center text-slate-600">No matching records.</p>}{loading && <p className="p-6 text-center text-slate-500">Loading…</p>}</div><div className="mt-4 flex items-center justify-between text-sm"><span>{total} records · page {page} of {Math.max(1, Math.ceil(total / pageSize))}</span><div className="flex gap-2"><button disabled={page <= 1 || loading} onClick={() => setPage((p) => p - 1)} className="rounded-md border px-3 py-2 disabled:opacity-40">Previous</button><button disabled={page >= Math.ceil(total / pageSize) || loading} onClick={() => setPage((p) => p + 1)} className="rounded-md border px-3 py-2 disabled:opacity-40">Next</button></div></div></SuperAdminPage>;
}
