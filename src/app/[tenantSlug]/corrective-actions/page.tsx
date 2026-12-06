import { PausedFeaturePage } from "@/components/PausedFeaturePage";

export default async function CorrectiveActionsPage({
  params,
}: {
  params: Promise<{ tenantSlug: string }>;
}) {
  const { tenantSlug } = await params;
  return <PausedFeaturePage tenantSlug={tenantSlug} feature="Corrective actions" />;
}
