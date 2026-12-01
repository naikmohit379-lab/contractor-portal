import type { ReactNode } from "react";
import { SuperAdminProvider } from "@/lib/superAdmin";

export const metadata = { robots: { index: false, follow: false }, title: "Roofora Platform Console" };
export default function SuperAdminLayout({ children }: { children: ReactNode }) { return <SuperAdminProvider>{children}</SuperAdminProvider>; }
