import { createHash, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { authorizeDocumentRequest } from "@/lib/documents/documentRequestAuth";
import { isDocumentTemplate } from "@/types/documentForms";
import { createServiceRoleSupabase } from "@/lib/supabase/serviceRole";
import { decryptArchiveCredential } from "@/lib/googleDriveArchive";
import { archiveQueuedDocumentPdfs } from "@/lib/runDocumentPdfQueue";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const form = await req.formData();
    const tenantSlug = String(form.get("tenantSlug") || "").trim();
    const templateId = String(form.get("templateId") || "").trim();
    const requestedSubmissionId = String(form.get("submissionId") || "").trim();
    const filename = String(form.get("filename") || "completed-form.pdf").replace(/[\\/<>\r\n]/g, "_").slice(0, 180);
    const pdfFile = form.get("file");
    if (!tenantSlug || !templateId || !(pdfFile instanceof File)) {
      return NextResponse.json({ error: "Invalid completed PDF request." }, { status: 400 });
    }
    if (requestedSubmissionId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestedSubmissionId)) {
      return NextResponse.json({ error: "Invalid submission ID." }, { status: 400 });
    }
    if ((pdfFile.type && pdfFile.type !== "application/pdf") || pdfFile.size <= 0 || pdfFile.size > 20 * 1024 * 1024) {
      return NextResponse.json({ error: "Completed PDF must be no larger than 20 MB." }, { status: 400 });
    }
    const bytes = new Uint8Array(await pdfFile.arrayBuffer());
    if (new TextDecoder().decode(bytes.slice(0, 5)) !== "%PDF-") {
      return NextResponse.json({ error: "The completed file is not a valid PDF." }, { status: 400 });
    }
    const auth = await authorizeDocumentRequest(req, tenantSlug, "audit.submit");
    if ("response" in auth) return auth.response;
    const { data: template, error: templateError } = await auth.supabase.from("form_templates")
      .select("id,schema").eq("id", templateId).eq("tenant_id", auth.tenant.id).maybeSingle();
    if (templateError || !template || !isDocumentTemplate(template.schema)) {
      return NextResponse.json({ error: "Document template not found." }, { status: 404 });
    }

    const service = createServiceRoleSupabase();
    if (!service) return NextResponse.json({ error: "Server storage is not configured." }, { status: 503 });
    const fileHash = createHash("sha256").update(bytes).digest("hex");
    const submissionId = requestedSubmissionId || randomUUID();
    if (requestedSubmissionId) {
      const { data: existing } = await service.from("document_submission_archives")
        .select("id,status,sha256,filename")
        .eq("id", submissionId).eq("tenant_id", auth.tenant.id).maybeSingle();
      if (existing) {
        if (existing.sha256 !== fileHash) return NextResponse.json({ error: "This submission ID is already used by a different PDF." }, { status: 409 });
        return NextResponse.json({ ok: true, status: existing.status === "uploaded" ? "uploaded" : "queued", submissionId, filename: existing.filename || filename }, { status: existing.status === "uploaded" ? 200 : 202 });
      }
    }
    const storageKey = `${auth.tenant.id}/submissions/${submissionId}.pdf`;
    const { error: storeError } = await service.storage.from("document-submissions").upload(storageKey, bytes, {
      contentType: "application/pdf",
      upsert: false,
    });
    if (storeError) return NextResponse.json({ error: `Could not queue the completed PDF: ${storeError.message}` }, { status: 500 });
    const { error: manifestError } = await service.from("document_submission_archives").insert({
      id: submissionId,
      tenant_id: auth.tenant.id,
      template_id: templateId,
      status: "queued",
      storage_key: storageKey,
      filename,
      sha256: fileHash,
      submitted_by: auth.user.id,
    });
    if (manifestError) {
      await service.storage.from("document-submissions").remove([storageKey]);
      return NextResponse.json({ error: "Could not queue the completed PDF." }, { status: 500 });
    }

    const { data: integration } = await service.from("tenant_google_drive_archives")
      .select("refresh_token_encrypted").eq("tenant_id", auth.tenant.id).maybeSingle();
    if (integration?.refresh_token_encrypted) {
      const refreshToken = decryptArchiveCredential(integration.refresh_token_encrypted as string);
      try {
        const delivery = await archiveQueuedDocumentPdfs(service, auth.tenant.id as string, refreshToken, submissionId);
        const { data: currentSubmission } = await service.from("document_submission_archives")
          .select("status").eq("id", submissionId).eq("tenant_id", auth.tenant.id).maybeSingle();
        const status = currentSubmission?.status === "uploaded" ? "uploaded" : "queued";
        return NextResponse.json({ ok: true, status, submissionId, filename, ...delivery }, { status: status === "uploaded" ? 200 : 202 });
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : "Drive upload will retry later.";
        return NextResponse.json({ ok: true, status: "queued", submissionId, filename, message }, { status: 202 });
      }
    }
    return NextResponse.json({ ok: true, status: "queued", submissionId, filename, message: "Waiting for Google Drive connection." }, { status: 202 });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Could not submit the completed PDF.";
    console.error("/api/templates/document-submit POST failed", { message });
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
