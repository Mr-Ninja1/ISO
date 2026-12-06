"use client";

import { useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";

export function NewTemplateRedirect({ tenantSlug }: { tenantSlug: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const editTemplateId = searchParams.get("editTemplateId");
  const categoryId = searchParams.get("categoryId");

  useEffect(() => {
    if (editTemplateId) {
      const workspaceParams = new URLSearchParams({ tenantSlug, view: "forms" });
      if (categoryId) workspaceParams.set("categoryId", categoryId);
      router.replace(`/workspace?${workspaceParams.toString()}`);
      return;
    }

    const importParams = new URLSearchParams();
    if (categoryId) importParams.set("categoryId", categoryId);
    const suffix = importParams.size ? `?${importParams.toString()}` : "";
    router.replace(`/${encodeURIComponent(tenantSlug)}/templates/import-document${suffix}`);
  }, [categoryId, editTemplateId, router, tenantSlug]);

  return null;
}
