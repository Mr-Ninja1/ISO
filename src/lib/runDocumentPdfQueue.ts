import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { uploadCompletedPdfToDrive } from "@/lib/googleDriveArchive";

export const DOCUMENT_PDF_BACKUP_GRACE_DAYS = 7;

export async function archiveQueuedDocumentPdfs(
  supabase: SupabaseClient,
  tenantId: string,
  refreshToken: string,
  submissionId?: string,
  options: { includeRecent?: boolean } = {},
) {
  const { data: uploadedRows } = await supabase.from("document_submission_archives")
    .select("id,storage_key")
    .eq("tenant_id", tenantId)
    .eq("status", "uploaded")
    .not("storage_key", "is", null)
    .limit(25);
  for (const row of uploadedRows || []) {
    const path = row.storage_key as string;
    const { error: removeError } = await supabase.storage.from("document-submissions").remove([path]);
    if (!removeError) {
      await supabase.from("document_submission_archives").update({ storage_key: null }).eq("id", row.id as string).eq("tenant_id", tenantId);
    }
  }

  let query = supabase.from("document_submission_archives")
    .select("id,filename,sha256,storage_key,status,attempts")
    .eq("tenant_id", tenantId)
    .eq("status", "queued")
    .order("created_at", { ascending: true })
    .limit(25);
  if (!options.includeRecent) {
    const eligibleBefore = new Date(Date.now() - DOCUMENT_PDF_BACKUP_GRACE_DAYS * 24 * 60 * 60 * 1000).toISOString();
    query = query.lt("created_at", eligibleBefore);
  }
  if (submissionId) query = query.eq("id", submissionId);
  const { data: rows, error } = await query;
  if (error) throw new Error(error.message);

  let uploaded = 0;
  let failed = 0;
  const errors: string[] = [];
  for (const row of rows || []) {
    const id = row.id as string;
    const storageKey = row.storage_key as string | null;
    try {
      if (!storageKey) throw new Error("Queued PDF is missing its temporary storage path.");
      const { data: object, error: downloadError } = await supabase.storage.from("document-submissions").download(storageKey);
      if (downloadError || !object) throw new Error(downloadError?.message || "Could not load the queued PDF.");
      const bytes = new Uint8Array(await object.arrayBuffer());
      const checksum = createHash("sha256").update(bytes).digest("hex");
      if (checksum !== row.sha256) throw new Error("Queued PDF failed its checksum check.");

      const driveFile = await uploadCompletedPdfToDrive(refreshToken, row.filename as string, bytes, id);
      const { error: updateError } = await supabase.from("document_submission_archives").update({
        status: "uploaded",
        drive_file_id: driveFile.fileId,
        uploaded_at: new Date().toISOString(),
        last_error: null,
      }).eq("id", id).eq("tenant_id", tenantId);
      if (updateError) throw new Error(updateError.message);

      const { error: removeError } = await supabase.storage.from("document-submissions").remove([storageKey]);
      if (removeError) throw new Error(removeError.message);
      await supabase.from("document_submission_archives").update({ storage_key: null }).eq("id", id).eq("tenant_id", tenantId);
      uploaded += 1;
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Drive upload failed.";
      await supabase.from("document_submission_archives").update({
        attempts: Number(row.attempts || 0) + 1,
        last_error: message.slice(0, 500),
      }).eq("id", id).eq("tenant_id", tenantId);
      errors.push(`${String(row.filename || "Submitted PDF")}: ${message.slice(0, 300)}`);
      failed += 1;
    }
  }
  return { uploaded, failed, queued: rows?.length || 0, errors };
}
