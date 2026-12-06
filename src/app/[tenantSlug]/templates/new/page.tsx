import { SearchParamsBoundary } from "@/components/SearchParamsBoundary";
import { NewTemplateRedirect } from "@/components/forms/NewTemplateRedirect";

export default async function NewTemplatePage({
  params,
}: {
  params: Promise<{ tenantSlug: string }>;
}) {
  const { tenantSlug } = await params;
  return (
    <SearchParamsBoundary quiet>
      <NewTemplateRedirect tenantSlug={tenantSlug} />
    </SearchParamsBoundary>
  );
}
