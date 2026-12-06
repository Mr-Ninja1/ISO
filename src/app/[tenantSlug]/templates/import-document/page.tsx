import { notFound } from "next/navigation";
import { DocumentImportClient } from "@/components/forms/DocumentImportClient";
import { isDocumentImportEnabled } from "@/lib/documents/featureFlag";

export default async function DocumentImportPage({ params, searchParams }: { params: Promise<{ tenantSlug: string }>; searchParams: Promise<{ categoryId?: string }> }) {
  if (!isDocumentImportEnabled()) notFound();
  const [{ tenantSlug }, query] = await Promise.all([params, searchParams]);
  return <DocumentImportClient tenantSlug={tenantSlug} initialCategoryId={query.categoryId === "my-forms" ? "" : query.categoryId || ""} />;
}
