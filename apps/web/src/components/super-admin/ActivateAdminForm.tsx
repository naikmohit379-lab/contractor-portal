"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { platformApi } from "@/lib/superAdmin";

export function ActivateAdminForm({ legacyLink = false }: { legacyLink?: boolean }) {
  const router = useRouter();
  const [token, setToken] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!legacyLink && window.location.hash) {
      const fragment = new URLSearchParams(window.location.hash.slice(1));
      setToken(fragment.get("token") ?? "");
    }
    // Remove any fragment from the address bar and browser history immediately.
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
  }, [legacyLink]);

  async function submit(event: FormEvent) {
    event.preventDefault(); setError("");
    if (!token) { setError("This invitation link is invalid or cannot be used. Ask a platform administrator for help."); return; }
    if (password !== confirm) { setError("Passwords do not match."); return; }
    try { await platformApi("/auth/accept-invite", { method: "POST", body: JSON.stringify({ token, password }) }); setDone(true); setToken(""); }
    catch { setError("This invitation link is invalid or cannot be used. Ask a platform administrator for help."); }
  }

  return <main className="grid min-h-screen place-items-center bg-ink-950 px-4 py-10"><section className="w-full max-w-md rounded-2xl bg-white p-7 text-slate-900"><h1 className="text-2xl font-bold">Activate your Roofora admin account</h1>{legacyLink ? <><p role="alert" className="mt-3 text-sm text-amber-800">This invitation link format is no longer accepted. Ask a platform administrator to resend your invitation.</p><Link className="mt-5 block text-center text-sm text-slate-600 underline" href="/super-admin/login">Back to sign in</Link></> : done ? <><p className="mt-3 text-slate-600">Account activated. Sign in next; you will be asked to enroll MFA before opening the platform console.</p><button onClick={() => router.replace("/super-admin/login")} className="mt-5 rounded-lg bg-ink-900 px-4 py-3 font-semibold text-white">Continue to sign in</button></> : <form onSubmit={submit} className="mt-5 space-y-4"><label className="block text-sm font-semibold">Create password<input className="mt-1 w-full rounded border border-slate-300 p-3" type="password" minLength={12} maxLength={128} autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></label><label className="block text-sm font-semibold">Confirm password<input className="mt-1 w-full rounded border border-slate-300 p-3" type="password" minLength={12} maxLength={128} autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} /></label>{error && <p role="alert" className="text-sm text-red-700">{error}</p>}<button disabled={!token} className="w-full rounded-lg bg-emerald-700 p-3 font-bold text-white disabled:opacity-50">Activate account</button><Link className="block text-center text-sm text-slate-600 underline" href="/super-admin/login">Back to login</Link></form>}</section></main>;
}
