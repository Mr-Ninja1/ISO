import { PausedFeaturePage } from "@/components/PausedFeaturePage";

export default async function WorkspaceTrainingPage({
  searchParams,
}: {
  searchParams: Promise<{ tenantSlug?: string }>;
}) {
  const { tenantSlug = "" } = await searchParams;
  return <PausedFeaturePage tenantSlug={tenantSlug} feature="Staff training" />;
}
