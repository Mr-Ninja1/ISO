import type { SupabaseClient } from "@supabase/supabase-js";
import { tenantDeactivationReasonFromRow } from "@/lib/tenantDeactivation";
import {
  buildWorkspacePayload,
  mapTemplateRowsToPayload,
  resolveSelectedWorkspaceCategoryId,
  MY_FORMS_CATEGORY_FILTER,
  type BuiltWorkspacePayload,
  type TemplateRowInput,
  type WorkspaceCategoryPayload,
  type WorkspaceTenantPayload,
} from "@/lib/workspacePayload";

/**
 * Workspace snapshot using Supabase greenfield tables:
 * tenants, tenant_members, categories, form_templates (snake_case columns).
 */
export async function fetchWorkspaceViaSupabase(
  supabase: SupabaseClient,
  tenantSlug: string,
  requestedCategoryId: string | null | undefined,
  options: { signal?: AbortSignal; userId?: string | null } = {},
): Promise<BuiltWorkspacePayload> {
  // Client routes can reuse the already-restored session identity instead of
  // making an extra auth.getUser network request before the RLS-protected reads.
  let userId = options.userId || null;
  if (!userId) {
    const {
      data: { user },
      error: userErr,
    } = await supabase.auth.getUser();

    if (userErr || !user) {
      const err = new Error("Unauthorized") as Error & { status?: number };
      err.status = 401;
      throw err;
    }
    userId = user.id;
  }

  let tenantQuery = supabase
    .from("tenants")
    .select("id,name,slug,logo_url,is_active,deactivation_reason")
    .eq("slug", tenantSlug);
  if (options.signal) tenantQuery = tenantQuery.abortSignal(options.signal);
  const { data: tenantRow, error: tenantErr } = await tenantQuery.maybeSingle();

  if (tenantErr) {
    const err = new Error(tenantErr.message) as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  if (!tenantRow) {
    const err = new Error("Tenant not found") as Error & { status?: number };
    err.status = 404;
    throw err;
  }

  if ((tenantRow as Record<string, unknown>).is_active === false) {
    const err = new Error("This brand has been deactivated") as Error & {
      status?: number;
      code?: string;
      deactivationReason?: string | null;
    };
    err.status = 403;
    err.code = "TENANT_DEACTIVATED";
    err.deactivationReason = tenantDeactivationReasonFromRow(tenantRow as Record<string, unknown>);
    throw err;
  }

  const tenantPayload: WorkspaceTenantPayload = {
    id: tenantRow.id as string,
    name: tenantRow.name as string,
    slug: tenantRow.slug as string,
    logoUrl: (tenantRow.logo_url as string | null) ?? null,
  };

  let membershipQuery = supabase
    .from("tenant_members")
    .select("id,role")
    .eq("tenant_id", tenantPayload.id)
    .eq("user_id", userId);
  if (options.signal) membershipQuery = membershipQuery.abortSignal(options.signal);

  let categoryQuery = supabase
    .from("categories")
    .select("id,name,sort_order")
    .eq("tenant_id", tenantPayload.id)
    .order("sort_order", { ascending: true })
    .order("name", { ascending: true });
  if (options.signal) categoryQuery = categoryQuery.abortSignal(options.signal);

  // Both reads are scoped by the resolved tenant and can safely run together.
  // This removes one cross-region database round trip from workspace startup.
  const [
    { data: membership, error: memErr },
    { data: categoryRows, error: catErr },
  ] = await Promise.all([membershipQuery.maybeSingle(), categoryQuery]);

  if (memErr || !membership) {
    const err = new Error("Forbidden") as Error & { status?: number };
    err.status = 403;
    throw err;
  }

  if (catErr) {
    const err = new Error(catErr.message) as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  const categoryList: WorkspaceCategoryPayload[] = (categoryRows ?? []).map((c) => ({
    id: c.id as string,
    name: c.name as string,
    sortOrder: Number(c.sort_order ?? 0),
  }));

  const selectedCategoryId = resolveSelectedWorkspaceCategoryId(categoryList, requestedCategoryId);

  let templateRowsForSelectedCategory: TemplateRowInput[] = [];
  if (selectedCategoryId || requestedCategoryId === MY_FORMS_CATEGORY_FILTER || categoryList.length === 0) {
    let templatesQuery = supabase
      .from("form_templates")
      .select("id,title,updated_at,category_id,schema")
      .eq("tenant_id", tenantPayload.id)
      .order("updated_at", { ascending: false });
    if (selectedCategoryId) templatesQuery = templatesQuery.eq("category_id", selectedCategoryId);
    if (options.signal) templatesQuery = templatesQuery.abortSignal(options.signal);
    const { data: tpls, error: tplErr } = await templatesQuery;

    if (tplErr) {
      const err = new Error(tplErr.message) as Error & { status?: number };
      err.status = 400;
      throw err;
    }

    templateRowsForSelectedCategory = (tpls ?? []).map((t) => ({
      id: t.id as string,
      title: t.title as string,
      updatedAt: t.updated_at as string,
      categoryId: (t.category_id as string | null) ?? null,
      schema: t.schema,
    }));
  }

  return buildWorkspacePayload({
    tenant: tenantPayload,
    membershipRole: membership.role,
    categories: categoryList,
    requestedCategoryId,
    templateRowsForSelectedCategory,
  });
}

export type TenantTemplateListItem = {
  id: string;
  title: string;
  categoryId: string | null;
  updatedAt: string;
};

/**
 * All live form templates for a tenant (not category-scoped).
 * Used by settings form management on Capacitor where `/api/workspace` only
 * returns the selected category's templates.
 */
export async function fetchTenantTemplatesViaSupabase(
  supabase: SupabaseClient,
  tenantSlug: string
): Promise<TenantTemplateListItem[]> {
  const {
    data: { user },
    error: userErr,
  } = await supabase.auth.getUser();

  if (userErr || !user) {
    const err = new Error("Unauthorized") as Error & { status?: number };
    err.status = 401;
    throw err;
  }

  const { data: tenantRow, error: tenantErr } = await supabase
    .from("tenants")
    .select("id")
    .eq("slug", tenantSlug)
    .maybeSingle();

  if (tenantErr) {
    const err = new Error(tenantErr.message) as Error & { status?: number };
    err.status = 400;
    throw err;
  }
  if (!tenantRow) {
    const err = new Error("Tenant not found") as Error & { status?: number };
    err.status = 404;
    throw err;
  }

  const { data: membership, error: memErr } = await supabase
    .from("tenant_members")
    .select("id")
    .eq("tenant_id", tenantRow.id)
    .eq("user_id", user.id)
    .maybeSingle();

  if (memErr) {
    const err = new Error(memErr.message) as Error & { status?: number };
    err.status = 400;
    throw err;
  }
  if (!membership) {
    const err = new Error("Forbidden") as Error & { status?: number };
    err.status = 403;
    throw err;
  }

  const { data: tpls, error: tplErr } = await supabase
    .from("form_templates")
    .select("id,title,updated_at,category_id,schema")
    .eq("tenant_id", tenantRow.id)
    .order("updated_at", { ascending: false });

  if (tplErr) {
    const err = new Error(tplErr.message) as Error & { status?: number };
    err.status = 400;
    throw err;
  }

  const rows: TemplateRowInput[] = (tpls ?? []).map((t) => ({
    id: t.id as string,
    title: t.title as string,
    updatedAt: t.updated_at as string,
    categoryId: (t.category_id as string | null) ?? null,
    schema: t.schema,
  }));

  return mapTemplateRowsToPayload(rows).map((t) => ({
    id: t.id,
    title: t.title,
    categoryId: t.categoryId,
    updatedAt: t.updatedAt,
  }));
}
