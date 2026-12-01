"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";

type HistoryItem = {
  id: string;
  actor: { id: string; name: string; email: string; role: string } | null;
  action: string;
  resourceType: string;
  resourceId?: string;
  at: string;
  ip?: string;
};
type SupportEvent = { id: string; admin: { name: string; email: string } | null; actorType?: string; action: string; sessionId?: string; at: string; reason?: string };

export default function StaffAccessHistoryPage() {
  const { can } = useAuth();
  const [page, setPage] = useState(1);
  const history = useQuery({
    queryKey: ["staff-access-history", page],
    queryFn: () => api<{ items: HistoryItem[]; supportEvents: SupportEvent[]; page: number; pageSize: number; total: number }>(`/contractor/staff-access-history?page=${page}&pageSize=25`),
    enabled: can("user:manage"),
  });

  if (!can("user:manage")) return <section className="panel mx-auto max-w-xl p-6"><h1 className="text-2xl font-bold">Owner or admin access required</h1><p className="mt-2 text-mist">Staff access history is visible only to company owners and admins.</p><Link href="/settings" className="mt-4 inline-flex text-ember underline">Back to settings</Link></section>;

  const formatTime = (value: string) => new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
  return <div className="max-w-5xl space-y-6">
    <header><Link href="/settings" className="text-sm text-ember underline">Settings</Link><h1 className="mt-2 text-3xl font-bold">Staff access history</h1><p className="mt-2 text-mist">Review team sign-ins and recorded work activity for your company. Platform support access is listed separately. Passwords, tokens, and private platform activity are never shown here.</p></header>
    {history.isLoading && <p className="panel p-5">Loading activity…</p>}
    {history.isError && <p role="alert" className="panel p-5 text-bad">Could not load staff history. {(history.error as Error).message}</p>}
    {history.data && <>
      <section className="panel p-5"><h2 className="text-xl font-bold">Team activity</h2><div className="mt-4 overflow-x-auto"><table className="w-full min-w-[680px] text-left text-sm"><thead className="border-b text-mist"><tr><th className="py-2">Employee</th><th>Activity</th><th>Record</th><th>Time</th></tr></thead><tbody className="divide-y divide-ink-600">{history.data.items.map((item) => <tr key={item.id}><td className="py-3">{item.actor ? <><strong>{item.actor.name}</strong><small className="block text-mist">{item.actor.email} · {item.actor.role}</small></> : <span>Former or deleted employee</span>}</td><td>{item.action.replaceAll(".", " ").replaceAll("_", " ")}</td><td>{item.resourceType}{item.resourceId ? ` · ${item.resourceId}` : ""}</td><td>{formatTime(item.at)}</td></tr>)}</tbody></table>{history.data.items.length === 0 && <p className="py-5 text-mist">No employee activity has been recorded yet.</p>}</div><div className="mt-4 flex items-center justify-between text-sm"><span>{history.data.total} recorded activities</span><div className="flex gap-2"><button className="rounded border border-ink-500 px-3 py-2 disabled:opacity-40" disabled={page <= 1} onClick={() => setPage((n) => n - 1)}>Previous</button><button className="rounded border border-ink-500 px-3 py-2 disabled:opacity-40" disabled={page * history.data.pageSize >= history.data.total} onClick={() => setPage((n) => n + 1)}>Next</button></div></div></section>
      <section className="panel p-5"><h2 className="text-xl font-bold">Roofora support access</h2><p className="mt-1 text-sm text-mist">Support access is time-limited and restricted to the approved company and permissions.</p><ul className="mt-3 divide-y divide-ink-600">{history.data.supportEvents.map((event) => <li key={event.id} className="py-3"><p><strong>{event.actorType === "system" ? "Roofora system" : event.admin?.name ?? "Roofora support administrator"}</strong> · {event.action.replaceAll(".", " ").replaceAll("_", " ")}</p><p className="text-sm text-mist">{formatTime(event.at)}{event.reason ? ` · ${event.reason}` : ""}</p></li>)}</ul>{history.data.supportEvents.length === 0 && <p className="mt-3 text-sm text-mist">No support-access events are recorded for this company.</p>}</section>
    </>}
  </div>;
}
