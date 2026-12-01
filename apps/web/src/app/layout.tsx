import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { BRAND } from "@/lib/brand";
import { Providers } from "./providers";
import "./globals.css";

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: { default: `${BRAND.name} | Roofing contractor portal`, template: `%s | ${BRAND.name}` },
  icons: { icon: "/roofora-mark.svg" },
  description:
    "Manage Indian roofing jobs, roof measurements, INR estimates, supplier orders and follow-up tasks in one workspace.",
  openGraph: { type: "website", siteName: BRAND.name, title: `${BRAND.name} | ${BRAND.tagline}` },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#0e131a", viewportFit: "cover" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
