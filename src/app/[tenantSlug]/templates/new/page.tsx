import { redirect } from "next/navigation";

export default async function NewTemplatePage({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string }>;
  searchParams: Promise<{ editTemplateId?: string; categoryId?: string }>;
}) {
  const [{ tenantSlug }, query] = await Promise.all([params, searchParams]);
  if (query.editTemplateId) {
    const workspaceParams = new URLSearchParams({ tenantSlug, view: "forms" });
    if (query.categoryId) workspaceParams.set("categoryId", query.categoryId);
    redirect(`/workspace?${workspaceParams.toString()}`);
  }
  const importParams = new URLSearchParams();
  if (query.categoryId) importParams.set("categoryId", query.categoryId);
  const suffix = importParams.size ? `?${importParams.toString()}` : "";
  redirect(`/${encodeURIComponent(tenantSlug)}/templates/import-document${suffix}`);
}
