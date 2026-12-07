import { notFound } from "next/navigation";
import Link from "next/link";
import { ssrCategoriesForTenant, ssrTenantBySlug, ssrTemplatesForTenant } from "@/lib/data/ssrQueries";
import { TenantSettingsForm } from "@/components/TenantSettingsForm";
import { TemplateManagementPanel } from "@/components/TemplateManagementPanel";
import { DeferredDetailsSection } from "@/components/DeferredDetailsSection";
import { FeatureSyncNotice } from "@/components/FeatureSyncNotice";
import { RouteOfflineGate } from "@/components/RouteOfflineGate";
import { SearchParamsBoundary } from "@/components/SearchParamsBoundary";
import { TenantSettingsStaffSection } from "@/components/TenantSettingsStaffSection";
import { AccountSettingsPanel } from "@/components/settings/AccountSettingsPanel";
import { SettingsPageClient } from "@/components/settings/SettingsPageClient";

const isCapacitorBuild = process.env.CAPACITOR_BUILD === "1";
const SSR_BUDGET_MS = 400;

export const dynamic = "force-dynamic";

type BudgetResult<T> = { timedOut: false; value: T } | { timedOut: true };

async function withBudget<T>(promise: Promise<T>, ms: number): Promise<BudgetResult<T>> {
  return Promise.race([
    promise.then((value) => ({ timedOut: false as const, value })),
    new Promise<BudgetResult<T>>((resolve) => {
      setTimeout(() => resolve({ timedOut: true }), ms);
    }),
  ]);
}

export default async function TenantSettingsPage({
  params,
}: {
  params: Promise<{ tenantSlug: string }>;
}) {
  const { tenantSlug } = await params;

  if (isCapacitorBuild) {
    return <SettingsPageClient routeSlug={tenantSlug} />;
  }

  try {
    const tenantResult = await withBudget(ssrTenantBySlug(tenantSlug), SSR_BUDGET_MS);

    if (tenantResult.timedOut) {
      // Slow DB — paint client shell immediately instead of holding navigation.
      return <SettingsPageClient routeSlug={tenantSlug} />;
    }
    const tenant = tenantResult.value;
    if (!tenant) notFound();

    const [categoriesResult, templatesResult] = await Promise.all([
      withBudget(ssrCategoriesForTenant(tenant.id), SSR_BUDGET_MS),
      withBudget(ssrTemplatesForTenant(tenant.id), SSR_BUDGET_MS),
    ]);

    if (categoriesResult.timedOut || templatesResult.timedOut) {
      return <SettingsPageClient routeSlug={tenantSlug} />;
    }

    const categories = categoriesResult.value;
    const templatesRaw = templatesResult.value;

    const categoryById = new Map(categories.map((c) => [c.id, c.name]));
    const templates = templatesRaw.map((t: Record<string, unknown>) => ({
      id: t.id as string,
      title: t.title as string,
      categoryId: (t.category_id as string | null) ?? null,
      categoryName: t.category_id ? categoryById.get(t.category_id as string) || "My forms" : "My forms",
      updatedAt: new Date(t.updated_at as string).toISOString(),
    }));

    return (
      <RouteOfflineGate
        title="Settings needs internet"
        message="Brand settings, staff, folders, and form management sync with your workspace. Open this page online to load and update them."
        hint="The individual controls stay blocked offline so changes cannot drift out of sync."
        backHref={`/workspace/forms?tenantSlug=${encodeURIComponent(tenant.slug)}`}
        backLabel="Back to workspace"
      >
        <div className="flex flex-col gap-6">
          <FeatureSyncNotice
            title="Live database sync"
            message="Brand settings, staff, folders, and form management can show cached data offline. Changes need internet to sync across devices."
          />

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <div className="flex flex-col gap-1">
              <h2 className="text-xl font-semibold">Brand Settings</h2>
              <p className="text-sm text-foreground/70">Manage your brand details</p>
            </div>

            <Link
              className="text-sm underline sm:text-right"
              href={`/workspace/forms?tenantSlug=${encodeURIComponent(tenant.slug)}`}
            >
              Back to workspace
            </Link>
          </div>

          <div className="flex flex-col gap-2 rounded-md border border-foreground/20 bg-background p-3 sm:flex-row sm:flex-wrap sm:items-center">
            <Link
              href={`/${tenant.slug}/templates/import-document`}
              className="inline-flex h-9 w-full items-center justify-center rounded-md border border-foreground/20 px-3 text-sm hover:bg-foreground/5 sm:w-auto"
            >
              Add a form
            </Link>
            <Link
              href={`/${tenant.slug}/templates/library`}
              className="inline-flex h-9 w-full items-center justify-center rounded-md border border-foreground/20 px-3 text-sm hover:bg-foreground/5 sm:w-auto"
            >
              Import from library
            </Link>
          </div>

          <DeferredDetailsSection title="Brand profile" defaultOpen>
            <TenantSettingsForm tenant={tenant} tenantSlug={tenant.slug} />
          </DeferredDetailsSection>

          <DeferredDetailsSection title="Your account">
            <AccountSettingsPanel />
          </DeferredDetailsSection>

          <DeferredDetailsSection title="Form management">
            <TemplateManagementPanel tenantSlug={tenant.slug} templates={templates} />
          </DeferredDetailsSection>

          <SearchParamsBoundary>
            <TenantSettingsStaffSection tenantSlug={tenant.slug} />
          </SearchParamsBoundary>
        </div>
      </RouteOfflineGate>
    );
  } catch {
    return <SettingsPageClient routeSlug={tenantSlug} />;
  }
}
