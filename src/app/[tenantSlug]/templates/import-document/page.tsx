import { notFound } from "next/navigation";
import { Suspense } from "react";
import { DocumentImportClient } from "@/components/forms/DocumentImportClient";
import { isDocumentImportEnabled } from "@/lib/documents/featureFlag";

export const dynamic = "force-dynamic";

export default async function DocumentImportPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
  if (!isDocumentImportEnabled()) notFound();
  const { tenantSlug } = await params;
  return (
    <Suspense fallback={<div className="min-h-32" />}>
      <DocumentImportClient tenantSlug={tenantSlug} />
    </Suspense>
  );
}
