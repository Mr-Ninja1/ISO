import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { authorizeDocumentRequest } from "@/lib/documents/documentRequestAuth";
import { createServiceRoleSupabase } from "@/lib/supabase/serviceRole";
import { decryptArchiveCredential, downloadCompletedPdfFromDrive } from "@/lib/googleDriveArchive";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const tenantSlug = (url.searchParams.get("tenantSlug") || "").trim();
  const submissionId = (url.searchParams.get("submissionId") || "").trim();
  if (!tenantSlug || !submissionId) {
    return NextResponse.json({ error: "tenantSlug and submissionId are required" }, { status: 400 });
  }

  const auth = await authorizeDocumentRequest(req, tenantSlug, "audit.view");
  if ("response" in auth) return auth.response;
  const service = createServiceRoleSupabase();
  if (!service) return NextResponse.json({ error: "PDF storage is unavailable" }, { status: 503 });

  const { data: submission, error } = await service.from("document_submission_archives")
    .select("id,status,storage_key,drive_file_id,filename,sha256")
    .eq("id", submissionId).eq("tenant_id", auth.tenant.id).maybeSingle();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!submission) return NextResponse.json({ error: "Submitted PDF not found" }, { status: 404 });

  try {
    let bytes: Uint8Array;
    if (submission.storage_key) {
      const { data, error: downloadError } = await service.storage
        .from("document-submissions").download(submission.storage_key as string);
      if (downloadError || !data) throw new Error(downloadError?.message || "Could not load the submitted PDF.");
      bytes = new Uint8Array(await data.arrayBuffer());
    } else if (submission.drive_file_id) {
      const { data: integration } = await service.from("tenant_google_drive_archives")
        .select("refresh_token_encrypted").eq("tenant_id", auth.tenant.id).maybeSingle();
      if (!integration?.refresh_token_encrypted) throw new Error("Reconnect Google Drive to open this submitted PDF.");
      bytes = await downloadCompletedPdfFromDrive(
        decryptArchiveCredential(integration.refresh_token_encrypted as string),
        submission.drive_file_id as string,
      );
    } else {
      throw new Error("Submitted PDF is not available yet.");
    }

    const checksum = createHash("sha256").update(bytes).digest("hex");
    if (checksum !== submission.sha256) throw new Error("Submitted PDF failed its integrity check.");
    const filename = String(submission.filename || "submitted-form.pdf").replace(/[\r\n"\\]/g, "_");
    return new NextResponse(Buffer.from(bytes), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Length": String(bytes.byteLength),
        "Content-Disposition": `inline; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (reason) {
    const message = reason instanceof Error ? reason.message : "Could not open the submitted PDF.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
