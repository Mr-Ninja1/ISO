"use client";

import { usePathname } from "next/navigation";
import { SoftNavLink } from "@/components/SoftNavLink";
import { useNavCapabilities } from "@/hooks/useNavCapabilities";
import { buildTenantHref } from "@/lib/client/tenantHref";
import { buildWorkspaceFormsHref } from "@/lib/client/workspaceNavigation";

function tabClass(active: boolean) {
  return "nav-pressable inline-flex h-10 flex-1 items-center justify-center rounded-md text-xs font-medium transition-all " +
    (active ? "bg-[var(--hse-teal)] text-white shadow-sm" : "text-[var(--hse-teal-mid)] hover:bg-[var(--hse-sky)]");
}

export function TenantBottomTabNav({ tenantSlug }: { tenantSlug: string }) {
  const pathname = usePathname();
  const caps = useNavCapabilities(tenantSlug);
  const formsHref = buildTenantHref(tenantSlug, "audits");
  const offlineHref = buildTenantHref(tenantSlug, "audits/local");
  const workspaceHref = buildWorkspaceFormsHref(tenantSlug);
  const settingsHref = buildTenantHref(tenantSlug, "settings");
  const active = (href: string) => {
    try {
      return Boolean(pathname?.startsWith(new URL(href, "https://local.invalid").pathname));
    } catch {
      return false;
    }
  };

  return (
    <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-[color-mix(in_srgb,var(--hse-teal)_15%,transparent)] bg-[var(--hse-cream)]/98 p-2 md:hidden" aria-label="Main navigation">
      <div className="mx-auto flex max-w-[760px] items-center gap-1">
        <SoftNavLink href={formsHref} active={active(formsHref) && !active(offlineHref)} className={tabClass}>Saved forms</SoftNavLink>
        <SoftNavLink href={offlineHref} active={active(offlineHref)} className={tabClass}>Offline forms</SoftNavLink>
        <SoftNavLink href={workspaceHref} active={active(workspaceHref)} className={tabClass}>Workspace</SoftNavLink>
        {caps.canSeeAdminRoutes ? <SoftNavLink href={settingsHref} active={active(settingsHref)} className={tabClass}>Settings</SoftNavLink> : null}
      </div>
    </nav>
  );
}
