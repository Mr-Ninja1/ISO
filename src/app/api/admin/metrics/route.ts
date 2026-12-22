import { NextResponse } from "next/server";
import { requirePlatformDeveloper } from "@/lib/platformDevelopers";
import { createServiceRoleSupabase } from "@/lib/supabase/serviceRole";

function bearerToken(req: Request) {
  const match = (req.headers.get("authorization") || "").match(/^Bearer\s+(.+)$/i);
  return match?.[1] || "";
}

export async function GET(req: Request) {
  const token = bearerToken(req);
  if (!token) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  try {
    await requirePlatformDeveloper(token);
    const svc = createServiceRoleSupabase();
    if (!svc) return NextResponse.json({ error: "Service role is not configured." }, { status: 500, headers: { "Cache-Control": "no-store" } });

    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const [tenants, members, announcements, activity] = await Promise.all([
      svc.from("tenants").select("id,is_active"),
      svc.from("tenant_members").select("user_id"),
      svc.from("tenant_announcements").select("id", { count: "exact", head: true }),
      svc.from("activity_logs").select("id", { count: "exact", head: true }).gte("created_at", since),
    ]);
    const failed = [tenants, members, announcements, activity].find((result) => result.error);
    if (failed?.error) {
      console.error("/api/admin/metrics query failed", { message: failed.error.message });
      return NextResponse.json({ error: "Could not load developer metrics." }, { status: 500, headers: { "Cache-Control": "no-store" } });
    }

    return NextResponse.json({
      totalBrands: tenants.data?.length || 0,
      activeBrands: tenants.data?.filter((tenant) => tenant.is_active !== false).length || 0,
      totalUsers: new Set((members.data || []).map((member) => member.user_id)).size,
      totalAnnouncements: announcements.count || 0,
      recentActivityCount: activity.count || 0,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const status = typeof error === "object" && error !== null && "status" in error && typeof error.status === "number" ? error.status : 500;
    if (status >= 500) console.error("/api/admin/metrics GET failed", { message: error instanceof Error ? error.message : "Unknown error" });
    return NextResponse.json({ error: status === 403 ? "Developer access required." : "Could not verify developer access." }, { status, headers: { "Cache-Control": "no-store" } });
  }
}
