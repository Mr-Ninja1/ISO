import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { hasPermission, type AppPermission } from "@/lib/roleGate";
import { createSupabaseWithBearer } from "@/lib/supabase/routeClient";
import { createServiceRoleSupabase } from "@/lib/supabase/serviceRole";

function getBearerToken(req: Request) {
  const header = req.headers.get("authorization") || req.headers.get("Authorization") || "";
  return header.match(/^Bearer\s+(.+)$/i)?.[1] || null;
}

export async function authorizeDocumentRequest(req: Request, tenantSlug: string, permission: AppPermission) {
  const token = getBearerToken(req);
  if (!token) return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) } as const;

  const authClient = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { persistSession: false } },
  );
  const { data: authData } = await authClient.auth.getUser(token);
  if (!authData.user) return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) } as const;

  const supabase = createSupabaseWithBearer(token);
  // Resolve the slug with the server key, then authorize only through the
  // caller's RLS-protected membership row. Tenant-table RLS can hide a valid
  // tenant from the direct lookup made by native bearer-token requests.
  const serviceSupabase = createServiceRoleSupabase();
  if (!serviceSupabase) return { response: NextResponse.json({ error: "Workspace lookup is unavailable" }, { status: 503 }) } as const;
  const { data: tenant, error: tenantError } = await serviceSupabase
    .from("tenants")
    .select("id,slug,name,logo_url")
    .eq("slug", tenantSlug)
    .maybeSingle();
  if (tenantError) return { response: NextResponse.json({ error: "Could not resolve workspace" }, { status: 503 }) } as const;
  if (!tenant) return { response: NextResponse.json({ error: "Tenant not found" }, { status: 404 }) } as const;

  const { data: membership, error: membershipError } = await supabase
    .from("tenant_members")
    .select("role")
    .eq("user_id", authData.user.id)
    .eq("tenant_id", tenant.id)
    .maybeSingle();
  if (membershipError) return { response: NextResponse.json({ error: "Could not resolve workspace access" }, { status: 403 }) } as const;
  if (!membership) return { response: NextResponse.json({ error: "You do not have access to this workspace" }, { status: 403 }) } as const;
  if (!hasPermission(membership.role, permission)) {
    return { response: NextResponse.json({ error: "Insufficient role permissions" }, { status: 403 }) } as const;
  }

  return { token, user: authData.user, tenant, supabase } as const;
}
