import { redirect } from "next/navigation";

export default async function TemplatesPage({
  params,
}: {
  params: Promise<{ tenantSlug: string }>;
}) {
  const { tenantSlug } = await params;
  redirect(`/workspace?tenantSlug=${encodeURIComponent(tenantSlug)}&view=forms`);
}
