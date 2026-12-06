import { createClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { hasPermission, type AppPermission } from "@/lib/roleGate";
import { createSupabaseWithBearer } from "@/lib/supabase/routeClient";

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
  const { data: tenant, error: tenantError } = await supabase
    .from("tenants")
    .select("id,slug,name,logo_url")
    .eq("slug", tenantSlug)
    .maybeSingle();
  if (tenantError || !tenant) return { response: NextResponse.json({ error: "Tenant not found" }, { status: 404 }) } as const;

  const { data: membership, error: membershipError } = await supabase
    .from("tenant_members")
    .select("role")
    .eq("tenant_id", tenant.id)
    .eq("user_id", authData.user.id)
    .maybeSingle();
  if (membershipError || !membership) return { response: NextResponse.json({ error: "Forbidden" }, { status: 403 }) } as const;
  if (!hasPermission(membership.role, permission)) {
    return { response: NextResponse.json({ error: "Insufficient role permissions" }, { status: 403 }) } as const;
  }

  return { token, user: authData.user, tenant, supabase } as const;
}
