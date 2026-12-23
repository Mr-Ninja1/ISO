import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { archiveAudit, uploadCompletedPdfToDrive, type ArchivedAudit } from "@/lib/googleDriveArchive";

describe("Google Drive PDF upload", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    process.env.GOOGLE_DRIVE_CLIENT_ID = "client-id";
    process.env.GOOGLE_DRIVE_CLIENT_SECRET = "client-secret";
    process.env.GOOGLE_DRIVE_REDIRECT_URI = "https://example.com/api/archive/google/callback";
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("creates PDF metadata and uploads raw media without multipart JSON parsing", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url === "https://oauth2.googleapis.com/token") {
        return new Response(JSON.stringify({ access_token: "access-token" }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/files?q=") && init?.method === undefined) {
        return new Response(JSON.stringify({ files: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.endsWith("/files?fields=id,name,size,mimeType") && init?.method === "POST") {
        const metadata = JSON.parse(String(init.body));
        assert.equal(metadata.name, "VEHICLE PRE-START INSPECTION.pdf");
        assert.equal(metadata.appProperties.isoProSubmissionId, "submission-id");
        return new Response(JSON.stringify({ id: "drive-file-id" }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/files/drive-file-id?uploadType=media") && init?.method === "PATCH") {
        assert.equal(init.headers instanceof Object && (init.headers as Record<string, string>)["Content-Type"], "application/pdf");
        assert.ok(Buffer.isBuffer(init.body));
        return new Response(JSON.stringify({
          id: "drive-file-id",
          name: "VEHICLE PRE-START INSPECTION.pdf",
          size: String((init.body as Buffer).byteLength),
          mimeType: "application/pdf",
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ error: { message: "Unexpected request" } }), { status: 500 });
    }) as typeof fetch;

    const pdf = new Uint8Array([37, 80, 68, 70, 45]);
    const result = await uploadCompletedPdfToDrive("refresh-token", "VEHICLE PRE-START INSPECTION.pdf", pdf, "submission-id");

    assert.equal(result.fileId, "drive-file-id");
    assert.equal(result.size, 5);
    assert.equal(calls.some((call) => call.url.includes("uploadType=multipart")), false);
    assert.ok(calls.some((call) => call.url.startsWith("https://www.googleapis.com/upload/drive/v3/files/drive-file-id?uploadType=media")));
  });
});

describe("Google Drive form data archive", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    process.env.GOOGLE_DRIVE_CLIENT_ID = "client-id";
    process.env.GOOGLE_DRIVE_CLIENT_SECRET = "client-secret";
    process.env.GOOGLE_DRIVE_REDIRECT_URI = "https://example.com/api/archive/google/callback";
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("uploads archive JSON as raw media without a multipart boundary", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    let folderIndex = 0;
    let archiveMetadata: Record<string, unknown> | null = null;
    let archiveBytes: Buffer | null = null;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url === "https://oauth2.googleapis.com/token") {
        return new Response(JSON.stringify({ access_token: "access-token" }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/files?q=")) {
        return new Response(JSON.stringify({ files: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.endsWith("/files?fields=id,name") && init?.method === "POST") {
        folderIndex += 1;
        return new Response(JSON.stringify({ id: `folder-${folderIndex}` }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.endsWith("/files?fields=id,appProperties") && init?.method === "POST") {
        archiveMetadata = JSON.parse(String(init.body)) as Record<string, unknown>;
        return new Response(JSON.stringify({ id: "archive-file-id", appProperties: archiveMetadata.appProperties }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/files/archive-file-id?uploadType=media") && init?.method === "PATCH") {
        assert.equal((init.headers as Record<string, string>)["Content-Type"], "application/json");
        assert.ok(Buffer.isBuffer(init.body));
        archiveBytes = init.body as Buffer;
        const metadata = archiveMetadata as Record<string, unknown>;
        return new Response(JSON.stringify({
          id: "archive-file-id",
          size: String(archiveBytes.byteLength),
          mimeType: "application/json",
          appProperties: metadata.appProperties,
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.includes("/files/archive-file-id?fields=id,size,mimeType,appProperties")) {
        const metadata = archiveMetadata as Record<string, unknown>;
        return new Response(JSON.stringify({
          id: "archive-file-id",
          size: String(archiveBytes?.byteLength || 0),
          mimeType: "application/json",
          appProperties: metadata.appProperties,
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ error: { message: "Unexpected request" } }), { status: 500 });
    }) as typeof fetch;

    const row: ArchivedAudit = {
      id: "audit-id",
      tenant_id: "tenant-id",
      template_id: "template-id",
      status: "SUBMITTED",
      created_at: "2026-12-23T07:00:00.000Z",
      updated_at: "2026-12-23T07:00:00.000Z",
      submitted_at: "2026-12-23T07:00:00.000Z",
      payload: { answers: { ok: true } },
      template_title: "Test form",
    };
    const chain = {
      upsert: async () => ({ error: null }),
      delete() { return this; },
      eq() { return this; },
      then(resolve: (value: { error: null }) => unknown, reject?: (reason: unknown) => unknown) {
        return Promise.resolve({ error: null } as const).then(resolve, reject);
      },
    };
    const supabase = { from: () => chain } as unknown as Parameters<typeof archiveAudit>[0];

    const result = await archiveAudit(supabase, "tenant-id", "refresh-token", row);
    const uploadedBytes = archiveBytes as Buffer | null;

    assert.equal(result.id, "audit-id");
    assert.equal(folderIndex, 5);
    assert.ok(uploadedBytes);
    assert.equal(JSON.parse(uploadedBytes.toString("utf8")).audit.id, "audit-id");
    assert.ok(calls.some((call) => call.url.startsWith("https://www.googleapis.com/upload/drive/v3/files/archive-file-id?uploadType=media") && call.init?.method === "PATCH"));
    assert.equal(calls.some((call) => call.url.includes("uploadType=multipart") || String(call.init?.headers).includes("multipart/related")), false);
  });
});
