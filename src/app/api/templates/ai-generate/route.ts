import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createSupabaseWithBearer } from "@/lib/supabase/routeClient";
import {
  assessFormSchemaContext,
  generateFormSchemaFromInput,
  looksLikeMeaningfulFormRequest,
  refineFormSchemaFromInput,
  sanitizeAiFormSchema,
} from "@/lib/ai/generateFormSchema";
import { getGeminiModelName, isGeminiConfigured } from "@/lib/ai/gemini";
import { validateSourceDocument } from "@/lib/ai/sourceDocument";
import { ensureTenantPlan, getAiQuotaStatus, recordAiUsage } from "@/lib/tenantPlan";
import type { FormSchemaV1 } from "@/types/forms";

function getBearerToken(req: Request) {
  const header = req.headers.get("authorization") || req.headers.get("Authorization") || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1] || null;
}

function parseAnswers(raw: string): Record<string, string> {
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      out[String(key)] = String(value ?? "").trim();
    }
    return out;
  } catch {
    return {};
  }
}

async function authorizeTenant(token: string, tenantSlug: string) {
  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { persistSession: false } },
  );
  const sb = createSupabaseWithBearer(token);
  const [userResult, tenantResult] = await Promise.all([
    supabase.auth.getUser(token),
    sb.from("tenants").select("id").eq("slug", tenantSlug).maybeSingle(),
  ]);
  const user = userResult.data.user;
  if (!user) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };

  const { data: tenant, error: te } = tenantResult;
  if (te || !tenant) return { error: NextResponse.json({ error: "Tenant not found" }, { status: 404 }) };

  const { data: membership, error: me } = await sb
    .from("tenant_members")
    .select("id")
    .eq("tenant_id", tenant.id)
    .eq("user_id", user.id)
    .maybeSingle();
  if (me || !membership) return { error: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };

  return { user, tenantId: tenant.id as string, sb };
}

export async function POST(req: Request) {
  try {
    const token = getBearerToken(req);
    if (!token) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    if (!isGeminiConfigured()) {
      return NextResponse.json(
        {
          error:
            "Gemini is not configured. Add GEMINI_API_KEY to your server environment (Google AI Studio → Create API key).",
        },
        { status: 500 },
      );
    }

    const contentType = req.headers.get("content-type") || "";
    let tenantSlug = "";
    let prompt = "";
    let phase = "generate";
    let answersRaw = "";
    let file: File | null = null;
    let schemaRaw: unknown = null;

    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      tenantSlug = String(formData.get("tenantSlug") || "").trim();
      prompt = String(formData.get("prompt") || "").trim();
      phase = String(formData.get("phase") || "generate").trim().toLowerCase();
      answersRaw = String(formData.get("answers") || "").trim();
      const schemaField = formData.get("schema");
      if (typeof schemaField === "string" && schemaField.trim()) {
        try {
          schemaRaw = JSON.parse(schemaField);
        } catch {
          schemaRaw = null;
        }
      }
      const rawFile = formData.get("file");
      file = rawFile instanceof File && rawFile.size > 0 ? rawFile : null;
    } else {
      const body = (await req.json().catch(() => ({}))) as {
        tenantSlug?: string;
        prompt?: string;
        phase?: string;
        answers?: Record<string, string>;
        schema?: FormSchemaV1;
      };
      tenantSlug = String(body.tenantSlug || "").trim();
      prompt = String(body.prompt || "").trim();
      phase = String(body.phase || "generate").trim().toLowerCase();
      answersRaw = body.answers ? JSON.stringify(body.answers) : "";
      schemaRaw = body.schema || null;
    }

    if (!tenantSlug) return NextResponse.json({ error: "tenantSlug is required" }, { status: 400 });

    const auth = await authorizeTenant(token, tenantSlug);
    if ("error" in auth && auth.error) return auth.error;

    const plan = await ensureTenantPlan(auth.sb, auth.tenantId);
    const quota = await getAiQuotaStatus(auth.sb, auth.tenantId, plan);

    if (phase === "refine") {
      if (!prompt.trim()) {
        return NextResponse.json({ error: "Describe how to refine the form." }, { status: 400 });
      }
      if (prompt.length > 2000) {
        return NextResponse.json({ error: "Refine instruction is too long (max 2000 characters)" }, { status: 400 });
      }
      if (!schemaRaw || typeof schemaRaw !== "object") {
        return NextResponse.json({ error: "Current form schema is required to refine." }, { status: 400 });
      }
      if (!quota.allowed) {
        return NextResponse.json(
          {
            error: `AI form limit reached for this month (${quota.used}/${quota.limit}). Contact your platform developer to upgrade this brand.`,
            code: "AI_QUOTA_EXCEEDED",
            quota,
          },
          { status: 402 },
        );
      }

      const currentSchema = sanitizeAiFormSchema(schemaRaw, "Form");
      const refined = await refineFormSchemaFromInput({
        schema: currentSchema,
        instruction: prompt,
      });

      await recordAiUsage(auth.sb, {
        tenantId: auth.tenantId,
        userId: auth.user.id,
        usageKind: "form_ai_generate",
        metadata: { phase: "refine", model: getGeminiModelName() },
      });

      const quotaAfter = await getAiQuotaStatus(auth.sb, auth.tenantId);
      return NextResponse.json({
        title: refined.schema.title,
        schema: refined.schema,
        sections: refined.schema.sections,
        summary: refined.summary || null,
        provider: "gemini",
        model: getGeminiModelName(),
        quota: {
          used: quotaAfter.used,
          limit: quotaAfter.limit,
          remaining: quotaAfter.remaining,
          unlimited: quotaAfter.unlimited,
        },
      });
    }

    if (!prompt && !file) {
      return NextResponse.json(
        { error: "Provide a description, a PDF/JPG/PNG document, or both." },
        { status: 400 },
      );
    }
    if (prompt && !looksLikeMeaningfulFormRequest(prompt)) {
      return NextResponse.json(
        {
          error: "This does not look like a usable form request. Please describe the form more clearly or attach a document.",
        },
        { status: 400 },
      );
    }
    if (prompt.length > 4000) {
      return NextResponse.json({ error: "Description is too long (max 4000 characters)" }, { status: 400 });
    }
    if (file) {
      const validated = validateSourceDocument(file);
      if (!validated.ok) {
        return NextResponse.json({ error: validated.error }, { status: 400 });
      }
    }

    if (phase === "generate" && !quota.allowed) {
      return NextResponse.json(
        {
          error: `AI form limit reached for this month (${quota.used}/${quota.limit}). Contact your platform developer to upgrade this brand.`,
          code: "AI_QUOTA_EXCEEDED",
          quota,
        },
        { status: 402 },
      );
    }

    const input = {
      prompt: prompt || undefined,
      image: file || undefined,
      clarifications: parseAnswers(answersRaw),
    };

    if (phase === "assess") {
      const assessment = await assessFormSchemaContext(input);
      return NextResponse.json({
        ...assessment,
        provider: "gemini",
        model: getGeminiModelName(),
        quota: {
          used: quota.used,
          limit: quota.limit,
          remaining: quota.remaining,
          unlimited: quota.unlimited,
        },
        copilotEnabled: plan.copilot_enabled,
      });
    }

    const { schema, extraction } = await generateFormSchemaFromInput(input);

    await recordAiUsage(auth.sb, {
      tenantId: auth.tenantId,
      userId: auth.user.id,
      usageKind: "form_ai_generate",
      metadata: { phase: "generate", model: getGeminiModelName() },
    });

    const quotaAfter = await getAiQuotaStatus(auth.sb, auth.tenantId);

    return NextResponse.json({
      title: schema.title,
      schema,
      sections: schema.sections,
      extraction: extraction || null,
      provider: "gemini",
      model: getGeminiModelName(),
      quota: {
        used: quotaAfter.used,
        limit: quotaAfter.limit,
        remaining: quotaAfter.remaining,
        unlimited: quotaAfter.unlimited,
      },
    });
  } catch (error: unknown) {
    console.error("/api/templates/ai-generate POST error", error);
    const msg = error instanceof Error ? error.message : "Server error";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
