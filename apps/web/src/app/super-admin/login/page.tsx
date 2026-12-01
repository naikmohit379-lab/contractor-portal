"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useSuperAdmin } from "@/lib/superAdmin";

export default function SuperAdminLoginPage() {
  const { status, stage, login } = useSuperAdmin();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (status === "pending" || status === "authenticated") { router.replace(stage === "authenticated" ? "/super-admin/dashboard" : "/super-admin/mfa"); return null; }
  async function submit(event: FormEvent) {
    event.preventDefault(); setError(""); setBusy(true);
    try { const next = await login(email, password); router.replace(next === "authenticated" ? "/super-admin/dashboard" : "/super-admin/mfa"); }
    catch (e) { setError(e instanceof Error ? e.message : "Sign in failed"); }
    finally { setBusy(false); }
  }
  return <main className="grid min-h-screen place-items-center bg-ink-950 px-4 py-10 text-white"><section className="w-full max-w-md rounded-2xl bg-white p-7 text-slate-900 shadow-2xl">
    <div className="flex items-center gap-3"><span className="grid size-11 place-items-center rounded-xl bg-sky font-bold text-ink-950">R</span><div><p className="text-xs font-bold uppercase tracking-widest text-slate-500">Roofora internal</p><h1 className="text-2xl font-bold">Platform Admin</h1></div></div>
    <p className="mt-5 text-sm text-slate-600">Sign in with your individual administrator account. Authenticator verification is required before the console opens.</p>
    <form onSubmit={submit} className="mt-6 space-y-4"><label className="block text-sm font-semibold">Email<input className="mt-1 w-full rounded-lg border border-slate-300 p-3" autoComplete="username" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></label><label className="block text-sm font-semibold">Password<input className="mt-1 w-full rounded-lg border border-slate-300 p-3" autoComplete="current-password" type="password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label>{error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}<button disabled={busy} className="w-full rounded-lg bg-ink-900 p-3 font-bold text-white disabled:opacity-50">{busy ? "Checking…" : "Continue"}</button></form>
  </section></main>;
}
