"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api/v1";
export type PlatformRole = "platform_super_admin" | "platform_admin" | "support_admin";
export type PlatformAdminAccount = { id: string; name: string; email: string; role: PlatformRole; permissions: string[]; mfaEnabled: boolean; lastLoginAt?: string };
type PlatformState = "loading" | "authenticated" | "pending" | "anonymous";
type SupportScope = { sessionId: string; companyId: string; companyName: string; expiresAt: string };
type PlatformContextValue = { status: PlatformState; stage?: "enrollment" | "challenge" | "authenticated"; admin: PlatformAdminAccount | null; recoveryCodes: string[]; supportScope: SupportScope | null; setSupportScope: (scope: SupportScope | null) => void; api: <T>(path: string, init?: RequestInit) => Promise<T>; login: (email: string, password: string) => Promise<string>; setRecoveryCodes: (codes: string[]) => void; logout: () => Promise<void>; can: (permission: string) => boolean; refresh: () => Promise<void> };
const Context = createContext<PlatformContextValue | null>(null);

export async function platformApi<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetch(`${API}/super-admin${path}`, { ...init, headers, credentials: "include", cache: "no-store" });
  if (response.status === 204) return undefined as T;
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body?.error?.message ?? "Request failed");
  return body as T;
}

export function SuperAdminProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<PlatformState>("loading");
  const [stage, setStage] = useState<PlatformContextValue["stage"]>();
  const [admin, setAdmin] = useState<PlatformAdminAccount | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [supportScope, setSupportScope] = useState<SupportScope | null>(null);

  const refresh = useCallback(async () => {
    try {
      const result = await platformApi<{ stage: PlatformContextValue["stage"]; admin?: PlatformAdminAccount }>("/auth/me");
      setStage(result.stage);
      setAdmin(result.admin ?? null);
      setStatus(result.stage === "authenticated" ? "authenticated" : "pending");
    } catch {
      setAdmin(null);
      setStage(undefined);
      setStatus("anonymous");
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  const login = useCallback(async (email: string, password: string) => {
    const result = await platformApi<{ stage: "enrollment" | "challenge" }>("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
    setStage(result.stage);
    setStatus("pending");
    return result.stage;
  }, []);
  const logout = useCallback(async () => {
    await platformApi("/auth/logout", { method: "POST" }).catch(() => undefined);
    setAdmin(null); setStage(undefined); setRecoveryCodes([]); setStatus("anonymous");
  }, []);
  const can = useCallback((permission: string) => admin?.role === "platform_super_admin" || !!admin?.permissions.includes(permission), [admin]);
  const api = useCallback(<T,>(path: string, init?: RequestInit) => {
    if (!supportScope || !/^\/(contractors|users|projects|measurements|payments|integrations)(\?|$)/.test(path)) return platformApi<T>(path, init);
    const [pathname, query = ""] = path.split("?", 2);
    const params = new URLSearchParams(query);
    params.set("supportSessionId", supportScope.sessionId);
    params.set("companyId", supportScope.companyId);
    return platformApi<T>(`${pathname}?${params.toString()}`, init);
  }, [supportScope]);
  const value = useMemo(() => ({ status, stage, admin, recoveryCodes, supportScope, setSupportScope, api, login, setRecoveryCodes, logout, can, refresh }), [status, stage, admin, recoveryCodes, supportScope, api, login, logout, can, refresh]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useSuperAdmin() {
  const context = useContext(Context);
  if (!context) throw new Error("useSuperAdmin must be used inside SuperAdminProvider");
  return context;
}
