import { redirect } from "next/navigation";

export default function LegacyActivateAdminPage(): never {
  // Do not pass the path token to a client component or the activation API.
  // The explicit fragment prevents a fragment from the legacy URL being inherited.
  redirect("/super-admin/activate?legacy=1#legacy-path-link");
}
