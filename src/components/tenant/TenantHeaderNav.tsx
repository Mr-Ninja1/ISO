"use client";

import { usePathname, useRouter } from "next/navigation";
import { Mail } from "lucide-react";
import { SoftNavLink } from "@/components/SoftNavLink";
import { buildGeneralSupportMailto } from "@/lib/supportContact";
import { HeaderKebabMenu, HeaderMenuItem } from "@/components/ui/HeaderKebabMenu";
import { buildTenantHref } from "@/lib/client/tenantHref";
import { buildWorkspaceFormsHref } from "@/lib/client/workspaceNavigation";
import { useNavCapabilities } from "@/hooks/useNavCapabilities";
import { navigateWithFeedback } from "@/lib/client/navigationLoading";

function navLinkClass(active: boolean) {
  return "nav-pressable rounded-xl border px-4 py-2 font-medium transition-all " +
    (active
      ? "border-foreground bg-foreground text-background shadow-md"
      : "border-border bg-surface/90 text-foreground hover:border-border-strong hover:bg-surface hover:shadow-sm");
}

export function TenantHeaderNav({ tenantSlug }: { tenantSlug: string }) {
  const pathname = usePathname();
  const router = useRouter();
  const caps = useNavCapabilities(tenantSlug);
  const workspaceHref = buildWorkspaceFormsHref(tenantSlug);
  const auditsHref = buildTenantHref(tenantSlug, "audits");
  const settingsHref = buildTenantHref(tenantSlug, "settings");
  const onAudits = pathname?.includes("/audits") ?? false;
  const onWorkspace = pathname === "/workspace";
  const onSettings = pathname?.includes("/settings") ?? false;
  const go = (href: string) => navigateWithFeedback(router, href, "push", { silent: true });

  if (pathname?.includes("/templates/import-document")) return null;

  return (
    <nav className="flex items-center gap-2 text-sm" aria-label="Main navigation">
      <SoftNavLink href={auditsHref} active={onAudits} className={(active) => "hidden sm:inline-flex " + navLinkClass(active)}>
        Saved forms
      </SoftNavLink>
      <SoftNavLink href={workspaceHref} active={onWorkspace} className={(active) => "hidden sm:inline-flex " + navLinkClass(active)}>
        Workspace
      </SoftNavLink>
      <HeaderKebabMenu label="More navigation" menuClassName="w-52">
        <HeaderMenuItem href={auditsHref} className={`hidden sm:flex ${onAudits ? "bg-foreground text-background" : ""}`} onClick={(e) => { e.preventDefault(); go(auditsHref); }}>
          Saved forms
        </HeaderMenuItem>
        <HeaderMenuItem href={workspaceHref} className={`hidden sm:flex ${onWorkspace ? "bg-foreground text-background" : ""}`} onClick={(e) => { e.preventDefault(); go(workspaceHref); }}>
          Workspace
        </HeaderMenuItem>
        {caps.canSeeAdminRoutes ? (
          <HeaderMenuItem href={settingsHref} className={onSettings ? "bg-foreground text-background" : ""} onClick={(e) => { e.preventDefault(); go(settingsHref); }}>
            Settings
          </HeaderMenuItem>
        ) : null}
        <HeaderMenuItem href={buildGeneralSupportMailto()}>
          <Mail className="h-4 w-4" />
          Contact support
        </HeaderMenuItem>
      </HeaderKebabMenu>
    </nav>
  );
}
