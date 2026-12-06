import { notFound } from "next/navigation";
import Link from "next/link";
import { ssrTenantWithCategories } from "@/lib/data/ssrQueries";
import { CategoriesManager } from "@/components/CategoriesManager";
import { CategoriesPageClient } from "@/components/categories/CategoriesPageClient";

const isCapacitorBuild = process.env.CAPACITOR_BUILD === "1";

export default async function CategoriesPage({
  params,
}: {
  params: Promise<{ tenantSlug: string }>;
}) {
  const { tenantSlug } = await params;

  if (isCapacitorBuild) {
    return <CategoriesPageClient routeSlug={tenantSlug} />;
  }

  const tenant = await ssrTenantWithCategories(tenantSlug);

  if (!tenant) notFound();

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <div className="flex flex-col gap-1">
          <h2 className="text-xl font-semibold">Form folders</h2>
          <p className="text-sm text-foreground/70">Organize your forms into folders</p>
        </div>

        <Link
          className="text-sm underline sm:text-right"
          href={`/workspace?tenantSlug=${encodeURIComponent(tenant.slug)}&view=forms`}
        >
          Back to workspace
        </Link>
      </div>

      <CategoriesManager tenant={tenant} />
    </div>
  );
}
