import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createServiceRoleSupabase } from "@/lib/supabase/serviceRole";
import { ensureTenantPlan } from "@/lib/tenantPlan";
import { isIndustrySectorCode } from "@/lib/industrySectors";

function getBearerToken(req: Request) {
  const header = req.headers.get("authorization") || req.headers.get("Authorization") || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1] || null;
}

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      name?: unknown;
      sectors?: unknown;
      otherSector?: unknown;
    };
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const hasSectorSelection = body.sectors !== undefined;
    const rawSectors = Array.isArray(body.sectors) ? body.sectors : [];
    const sectors = [...new Set(rawSectors.filter((value): value is string => typeof value === "string").map((value) => value.trim()))];
    const otherSector = typeof body.otherSector === "string" ? body.otherSector.trim() : "";

    if (name.length < 2 || name.length > 100) {
      return NextResponse.json({ error: "Brand name must be between 2 and 100 characters." }, { status: 400 });
    }
    if (
      (hasSectorSelection && !Array.isArray(body.sectors)) ||
      (hasSectorSelection && !sectors.length) ||
      sectors.length > 10 ||
      sectors.some((sector) => !isIndustrySectorCode(sector))
    ) {
      return NextResponse.json({ error: "Choose at least one valid sector for your brand." }, { status: 400 });
    }
    if (sectors.includes("other") && (otherSector.length < 2 || otherSector.length > 100)) {
      return NextResponse.json({ error: "Enter your sector (2 to 100 characters)." }, { status: 400 });
    }

    const token = getBearerToken(req);
    if (!token) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

    if (!supabaseUrl || !supabaseAnonKey) {
      return NextResponse.json({ error: "Supabase environment variables are not configured." }, { status: 500 });
    }

    const supabaseAuth = createClient(supabaseUrl, supabaseAnonKey, { auth: { persistSession: false } });

    const {
      data: { user },
      error: userError,
    } = await supabaseAuth.auth.getUser(token);

    if (userError) {
      console.warn("/api/tenants/create: supabase getUser error", userError.message);
    }

    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const svc = createServiceRoleSupabase();
    if (!svc) {
      return NextResponse.json(
        {
          error:
            "SUPABASE_SERVICE_ROLE_KEY is not set. Brand creation requires the service role on the server.",
        },
        { status: 500 }
      );
    }

    let slug = name
      .toLowerCase()
      .trim()
      .replace(/\s+/g, "-")
      .replace(/[^a-z0-9-]/g, "");

    if (!slug) {
      slug = `brand-${Math.random().toString(36).slice(2, 8)}`;
    }

    let attempt = 0;
    let uniqueSlug = slug;
    while (attempt < 10) {
      const { data: existing } = await svc.from("tenants").select("id").eq("slug", uniqueSlug).maybeSingle();
      if (!existing) break;
      uniqueSlug = `${slug}-${++attempt}`;
    }

    const { data: tenant, error: tenantErr } = await svc
      .from("tenants")
      .insert({ name, slug: uniqueSlug, is_active: true })
      .select("id, slug")
      .single();

    if (tenantErr || !tenant) {
      return NextResponse.json({ error: tenantErr?.message || "Failed to create tenant" }, { status: 500 });
    }

    if (sectors.length) {
      const { error: sectorErr } = await svc.from("tenant_sectors").insert(
        sectors.map((sectorCode) => ({
          tenant_id: tenant.id,
          sector_code: sectorCode,
          custom_label: sectorCode === "other" ? otherSector : null,
        })),
      );

      if (sectorErr) {
        await svc.from("tenants").delete().eq("id", tenant.id);
        return NextResponse.json({ error: sectorErr.message }, { status: 500 });
      }
    }

    const { error: memberErr } = await svc.from("tenant_members").insert({
      tenant_id: tenant.id,
      user_id: user.id,
      role: "ADMIN",
    });

    if (memberErr) {
      await svc.from("tenants").delete().eq("id", tenant.id);
      return NextResponse.json({ error: memberErr.message }, { status: 500 });
    }

    await ensureTenantPlan(svc, tenant.id);

    return NextResponse.json({
      slug: tenant.slug,
      tenantId: tenant.id,
      sectors,
      isActive: true,
      mode: "free",
      plan: {
        storageLimitMb: 512,
        aiMonthlyQuota: 4,
        copilotEnabled: true,
      },
    });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : "Failed to create tenant";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
