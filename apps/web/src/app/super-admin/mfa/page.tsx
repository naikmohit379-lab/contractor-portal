"use client";

import { useEffect, useState, type FormEvent } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { platformApi, useSuperAdmin } from "@/lib/superAdmin";

export default function PlatformMfaPage() {
  const { status, stage, admin, refresh, recoveryCodes, setRecoveryCodes } = useSuperAdmin();
  const router = useRouter();
  const [enrollment, setEnrollment] = useState<{ qrDataUrl: string; manualEntryKey: string; account: string } | null>(null);
  const [code, setCode] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (status === "anonymous") router.replace("/super-admin/login"); if (status === "authenticated" && recoveryCodes.length === 0) router.replace("/super-admin/dashboard"); }, [status, recoveryCodes.length, router]);

  async function startEnrollment() { setError(""); setBusy(true); try { setEnrollment(await platformApi("/auth/mfa/enroll", { method: "POST" })); } catch (e) { setError(e instanceof Error ? e.message : "Enrollment could not start"); } finally { setBusy(false); } }
  async function verify(event: FormEvent) {
    event.preventDefault(); setError(""); setBusy(true);
    try {
      const result = await platformApi<{ recoveryCodes?: string[] }>(stage === "enrollment" ? "/auth/mfa/confirm" : "/auth/mfa/verify", { method: "POST", body: JSON.stringify({ code }) });
      if (result.recoveryCodes) setRecoveryCodes(result.recoveryCodes);
      await refresh();
      if (!result.recoveryCodes) router.replace("/super-admin/dashboard");
    } catch (e) { setError(e instanceof Error ? e.message : "MFA verification failed"); }
    finally { setBusy(false); }
  }
  async function submitRecoveryCode() { setError(""); setBusy(true); try { await platformApi("/auth/mfa/recovery", { method: "POST", body: JSON.stringify({ code }) }); await refresh(); router.replace("/super-admin/dashboard"); } catch (e) { setError(e instanceof Error ? e.message : "Recovery code was rejected"); } finally { setBusy(false); } }
  async function requestReset(event: FormEvent) { event.preventDefault(); setError(""); setBusy(true); try { await platformApi("/auth/mfa/reset-request", { method: "POST", body: JSON.stringify({ reason }) }); setError("MFA reset request submitted for independent Super Admin review."); } catch (e) { setError(e instanceof Error ? e.message : "Request could not be submitted"); } finally { setBusy(false); } }

  if (status === "loading" || status === "anonymous" || (status === "authenticated" && recoveryCodes.length === 0)) return <main className="min-h-screen bg-ink-950 p-8 text-white">Checking administrator session…</main>;
  if (recoveryCodes.length) return <main className="grid min-h-screen place-items-center bg-ink-950 px-4 py-10"><section className="w-full max-w-xl rounded-2xl bg-white p-7 text-slate-900"><p className="text-xs font-bold uppercase tracking-widest text-emerald-700">One-time recovery codes</p><h1 className="mt-2 text-2xl font-bold">Save these before continuing</h1><p className="mt-2 text-sm text-slate-600">Each code works once. They will disappear when you leave this screen.</p><ol className="mt-5 grid grid-cols-2 gap-2 font-mono">{recoveryCodes.map((item) => <li key={item} className="rounded bg-slate-100 p-3">{item}</li>)}</ol><button className="mt-6 rounded-lg bg-ink-900 px-5 py-3 font-semibold text-white" onClick={() => { setRecoveryCodes([]); router.replace("/super-admin/dashboard"); }}>I saved these codes</button></section></main>;

  return <main className="grid min-h-screen place-items-center bg-ink-950 px-4 py-10"><section className="w-full max-w-xl rounded-2xl bg-white p-7 text-slate-900 shadow-2xl"><p className="text-xs font-bold uppercase tracking-widest text-emerald-700">Roofora administrator security</p><h1 className="mt-2 text-2xl font-bold">{stage === "enrollment" ? "Set up an authenticator" : "Verify your identity"}</h1><p className="mt-2 text-sm text-slate-600">{admin?.email ?? "Your platform account"} · MFA is required before privileged access.</p>
    {stage === "enrollment" && !enrollment && <button onClick={() => void startEnrollment()} disabled={busy} className="mt-6 rounded-lg bg-ink-900 px-5 py-3 font-semibold text-white">{busy ? "Preparing…" : "Set up MFA"}</button>}
    {enrollment && <div className="mt-5 flex flex-col items-start gap-4 sm:flex-row"><Image unoptimized src={enrollment.qrDataUrl} alt="Authenticator setup QR code" width={220} height={220} className="rounded border p-2"/><div><p className="font-semibold">Scan with your authenticator app</p><p className="mt-2 text-sm text-slate-600">If you cannot scan, enter this key manually:</p><code className="mt-2 block break-all rounded bg-slate-100 p-3 text-sm">{enrollment.manualEntryKey}</code></div></div>}
    <form onSubmit={verify} className="mt-6 space-y-3"><label className="block text-sm font-semibold">{stage === "enrollment" ? "Authenticator code" : "6-digit authenticator code"}<input className="mt-1 w-full rounded-lg border border-slate-300 p-3 font-mono tracking-widest" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} required /></label><button disabled={busy || (stage === "enrollment" && !enrollment)} className="w-full rounded-lg bg-emerald-700 p-3 font-bold text-white disabled:opacity-50">{stage === "enrollment" ? "Confirm and enable MFA" : "Verify and sign in"}</button>{stage === "challenge" && <button type="button" disabled={busy} onClick={() => void submitRecoveryCode()} className="w-full rounded-lg border border-slate-300 p-3 font-semibold">Use a recovery code</button>}</form>
    {stage === "challenge" && <details className="mt-6"><summary className="cursor-pointer text-sm font-semibold">Lost access to your authenticator?</summary><form className="mt-3 space-y-3" onSubmit={requestReset}><label className="block text-sm">Explain why the reset is needed<textarea className="mt-1 w-full rounded-lg border border-slate-300 p-3" rows={3} minLength={15} maxLength={500} required value={reason} onChange={(e) => setReason(e.target.value)} /></label><button disabled={busy} className="rounded-lg border border-slate-300 px-4 py-2 text-sm">Request MFA reset approval</button></form></details>}
    {error && <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
  </section></main>;
}
