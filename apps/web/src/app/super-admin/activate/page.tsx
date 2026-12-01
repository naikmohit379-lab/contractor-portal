import { ActivateAdminForm } from "@/components/super-admin/ActivateAdminForm";

export default async function ActivateAdminPage({ searchParams }: { searchParams: Promise<{ legacy?: string }> }) {
  const params = await searchParams;
  return <ActivateAdminForm legacyLink={params.legacy === "1"} />;
}
