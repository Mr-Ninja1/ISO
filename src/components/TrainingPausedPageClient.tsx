"use client";

import { useSearchParams } from "next/navigation";
import { PausedFeaturePage } from "@/components/PausedFeaturePage";

export function TrainingPausedPageClient() {
  const tenantSlug = useSearchParams().get("tenantSlug") || "";
  return <PausedFeaturePage tenantSlug={tenantSlug} feature="Staff training" />;
}
