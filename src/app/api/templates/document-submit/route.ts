import { createHash, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { authorizeDocumentRequest } from "@/lib/documents/documentRequestAuth";
import { isDocumentTemplate } from "@/types/documentForms";
import { isHtmlDocumentTemplate } from "@/types/htmlDocument";
import { createServiceRoleSupabase } from "@/lib/supabase/serviceRole";
import { decryptArchiveCredential, uploadCompletedPdfToDrive } from "@/lib/googleDriveArchive";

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
    if (templateError || !template || (!isDocumentTemplate(template.schema) && !isHtmlDocumentTemplate(template.schema))) {
      return NextResponse.json({ error: "Document template not found." }, { status: 404 });
    }

    const service = createServiceRoleSupabase();
    if (!service) return NextResponse.json({ error: "Server storage is not configured." }, { status: 503 });
    const fileHash = createHash("sha256").update(bytes).digest("hex");
    const submissionId = requestedSubmissionId || randomUUID();
    const { data: existing, error: existingError } = await service.from("document_submission_archives")
      .select("id,status,sha256,filename,storage_key,drive_file_id")
      .eq("id", submissionId).eq("tenant_id", auth.tenant.id).maybeSingle();
    if (existingError) return NextResponse.json({ error: "Could not check this submission status." }, { status: 503 });
    if (existing && existing.sha256 !== fileHash) {
      return NextResponse.json({ error: "This submission ID is already used by a different PDF." }, { status: 409 });
    }
    if (existing?.status === "uploaded") {
      return NextResponse.json({ ok: true, status: "uploaded", submissionId, filename: existing.filename || filename }, { status: 200 });
    }

    const { data: driveIntegration, error: driveIntegrationError } = await service.from("tenant_google_drive_archives")
      .select("refresh_token_encrypted").eq("tenant_id", auth.tenant.id).maybeSingle();
    if (driveIntegrationError) return NextResponse.json({ error: "Could not check Google Drive connection." }, { status: 503 });

    if (driveIntegration?.refresh_token_encrypted) {
      const refreshToken = decryptArchiveCredential(driveIntegration.refresh_token_encrypted as string);
      const driveFile = await uploadCompletedPdfToDrive(refreshToken, filename, bytes, submissionId);
      const metadata = {
        status: "uploaded",
        storage_key: null,
        drive_file_id: driveFile.fileId,
        filename: driveFile.filename,
        sha256: fileHash,
        uploaded_at: new Date().toISOString(),
        last_error: null,
      };
      const { error: manifestError } = existing
        ? await service.from("document_submission_archives").update(metadata).eq("id", submissionId).eq("tenant_id", auth.tenant.id)
        : await service.from("document_submission_archives").insert({
          id: submissionId,
          tenant_id: auth.tenant.id,
          template_id: templateId,
          submitted_by: auth.user.id,
          ...metadata,
        });
      if (manifestError) {
        // Retrying with the same submission ID finds the same Drive file.
        console.error("Could not record Drive PDF submission", { submissionId, tenantId: auth.tenant.id, message: manifestError.message });
        return NextResponse.json({ error: "The PDF reached Google Drive, but its submission record could not be updated. Retry sync to finish recording it." }, { status: 503 });
      }
      if (existing?.storage_key) {
        // Remove any older queued copy after the Drive copy and metadata are confirmed.
        await service.storage.from("document-submissions").remove([existing.storage_key]).catch(() => undefined);
      }
      return NextResponse.json({ ok: true, status: "uploaded", submissionId, filename: driveFile.filename, driveFileId: driveFile.fileId }, { status: 200 });
    }

    // Keep the existing private-storage queue for tenants that have not connected Drive.
    if (existing) {
      return NextResponse.json({ ok: true, status: "queued", submissionId, filename: existing.filename || filename }, { status: 202 });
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

    return NextResponse.json({
      ok: true,
      status: "queued",
      submissionId,
      filename,
      message: "PDF saved. Google Drive backup runs after the one-week storage period.",
    }, { status: 202 });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Could not submit the completed PDF.";
    console.error("/api/templates/document-submit POST failed", { message });
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
