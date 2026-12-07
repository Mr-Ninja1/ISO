"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { PdfGeneratorButton } from "@/components/forms/PdfGeneratorButton";
import { collectReportEvidencePhotos } from "@/lib/reportEvidence";
import { useAuth } from "@/components/AuthProvider";
import { getWorkspaceAccessToken } from "@/lib/client/sessionAccessToken";
import type { AuditReportData } from "@/types/auditReport";
import { AuditReportDisplay } from "@/components/forms/AuditReportDisplay";
import { ReportSnapshotCacheWriter } from "@/components/forms/ReportSnapshotCacheWriter";
import { apiUrl } from "@/lib/client/apiBase";
import { useAppOffline } from "@/lib/client/useAppOffline";
import { resolveAuditId, resolveTenantSlug } from "@/lib/client/resolveTenantSlug";
import { buildAuditReportHref, buildTenantHref } from "@/lib/client/tenantHref";
import {
  buildReportFromDeviceStores,
  buildReportFromListCache,
  enrichReportWithCachedTemplateSchema,
  parseReportSnapshotFromLocalStorage,
} from "@/lib/client/loadLocalAuditReport";
import type { FormSchemaV1 } from "@/types/forms";
import { normalizeFormSchema } from "@/lib/normalizeFormSchema";
import { recommendedPdfOrientationForColumns } from "@/lib/formFieldConstants";
import { downloadSubmittedPdf, getLocalSubmittedPdfUrl } from "@/lib/client/documentPdfSubmissions";
import { dbPutPdfSubmission } from "@/lib/client/formsDb";

const SubmittedPdfPreview = dynamic(
  () => import("@/components/forms/SubmittedPdfPreview").then((module) => module.SubmittedPdfPreview),
  { loading: () => <div className="rounded-md border border-foreground/15 bg-background p-4 text-sm text-foreground/65">Opening PDF…</div> }
);

export type { AuditReportData };

export function AuditReportPageClient({
  routeSlug,
  routeAuditId,
}: {
  routeSlug: string;
  routeAuditId: string;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const tenantSlug = useMemo(
    () =>
      resolveTenantSlug({
        routeParam: routeSlug,
        pathname,
        querySlug: searchParams.get("tenantSlug"),
      }),
    [routeSlug, pathname, searchParams]
  );
  const auditId = useMemo(() => {
    const resolved = resolveAuditId(pathname, searchParams.toString());
    if (resolved) return resolved;
    const fromQuery = (searchParams.get("auditId") || "").trim();
    if (fromQuery && fromQuery !== "_") return fromQuery;
    if (routeAuditId && routeAuditId !== "_") return routeAuditId;
    return "";
  }, [pathname, searchParams, routeAuditId]);

  const { session, user } = useAuth();
  const offline = useAppOffline();
  const accessToken = getWorkspaceAccessToken(session);
  const userId = user?.id || session?.user?.id || null;

  const [audit, setAudit] = useState<AuditReportData | null>(null);
  const [documentPdfUrl, setDocumentPdfUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => () => {
    if (documentPdfUrl) URL.revokeObjectURL(documentPdfUrl);
  }, [documentPdfUrl]);

  useEffect(() => {
    if (!tenantSlug || !auditId) {
      setLoading(false);
      setError("Invalid report link.");
      return;
    }

    let cancelled = false;

    void (async () => {
      setLoading(true);
      setError("");

      const fromStorage = parseReportSnapshotFromLocalStorage(tenantSlug, auditId);
      const fromList = buildReportFromListCache(userId, tenantSlug, auditId);
      const fromDevicePromise = buildReportFromDeviceStores(tenantSlug, auditId);

      const applyLocal = async (row: AuditReportData | null) => {
        if (!row || cancelled) return false;
        const templateId = row.templateId || fromList?.templateId;
        const merged: AuditReportData = {
          ...row,
          templateId,
          payload:
            Object.keys(row.payload || {}).length > 0
              ? row.payload
              : fromStorage?.payload || fromList?.payload || row.payload,
        };
        const enriched = await enrichReportWithCachedTemplateSchema(tenantSlug, templateId, merged);
        setAudit(enriched);
        if (enriched.documentPdf) {
          const pdfId = enriched.id.startsWith("pending:") ? enriched.id.slice("pending:".length) : enriched.id;
          const localUrl = await getLocalSubmittedPdfUrl(pdfId);
          if (localUrl && !cancelled) setDocumentPdfUrl(localUrl);
        }
        return Boolean(enriched.template?.schema);
      };

      let localDisplayable = Boolean(fromStorage || fromList);
      const schemaFromCache = await applyLocal(fromStorage || fromList);
      // Show local payload immediately — do not wait on schema enrichment or network.
      if (fromStorage || fromList) {
        setLoading(false);
      } else if (schemaFromCache) {
        setLoading(false);
      }

      const fromDevice = await fromDevicePromise;
      if (fromDevice) {
        localDisplayable = true;
        await applyLocal(fromDevice);
        if (!cancelled) setLoading(false);
        if (fromDevice.documentPdf) return;
      }

      if (offline || !accessToken) {
        if (!cancelled) {
          setLoading(false);
          if (!localDisplayable) {
            setError(
              "This form is not available offline on this device. Open it once while online after submitting, or stay offline and open it right after you submit."
            );
          }
        }
        return;
      }

      try {
        const url = new URL(apiUrl("/api/audit/report"));
        url.searchParams.set("tenantSlug", tenantSlug);
        url.searchParams.set("auditId", auditId);

        const res = await fetch(url.toString(), { headers: { Authorization: `Bearer ${accessToken}` } });
        const json = (await res.json().catch(() => ({}))) as {
          audit?: AuditReportData & { templateId?: string };
          error?: string;
        };
        if (!res.ok) {
          throw new Error(json?.error || `Failed to load report (${res.status})`);
        }
        if (cancelled || !json.audit) {
          if (!localDisplayable) throw new Error("Report data missing from server.");
          return;
        }

        localDisplayable = true;
        const next: AuditReportData = {
          ...json.audit,
          templateId: json.audit.templateId,
          payload:
            json.audit.payload && typeof json.audit.payload === "object" && !Array.isArray(json.audit.payload)
              ? (json.audit.payload as Record<string, unknown>)
              : {},
          template: {
            title: json.audit.template?.title || "Form",
            schema: (json.audit.template?.schema as FormSchemaV1 | null) ?? null,
          },
        };

        if (next.documentPdf) {
          const pdfUrl = new URL(apiUrl("/api/audit/document-pdf"));
          pdfUrl.searchParams.set("tenantSlug", tenantSlug);
          pdfUrl.searchParams.set("submissionId", auditId);
          const pdfResponse = await fetch(pdfUrl.toString(), {
            headers: { Authorization: `Bearer ${accessToken}` },
          });
          if (!pdfResponse.ok) {
            const pdfError = await pdfResponse.json().catch(() => ({})) as { error?: string };
            throw new Error(pdfError.error || "Could not open the submitted PDF.");
          }
          const pdfBlob = await pdfResponse.blob();
          const objectUrl = URL.createObjectURL(pdfBlob);
          if (next.templateId) {
            void pdfBlob.arrayBuffer().then((pdfBytes) => dbPutPdfSubmission({
              id: next.id,
              tenantSlug,
              templateId: next.templateId!,
              templateTitle: next.template.title,
              filename: next.documentFilename || "submitted-form.pdf",
              pdfBytes,
              createdAt: Date.parse(next.createdAt) || Date.now(),
              pendingSync: false,
            })).catch(() => {});
          }
          if (cancelled) {
            URL.revokeObjectURL(objectUrl);
            return;
          }
          setDocumentPdfUrl(objectUrl);
          setAudit(next);
          setError("");
          return;
        }

        const withSchema =
          next.template.schema || !next.templateId
            ? next
            : await enrichReportWithCachedTemplateSchema(tenantSlug, next.templateId, next);

        if (!cancelled) {
          setAudit(withSchema);
          setError("");
        }
      } catch (err: unknown) {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : "Failed to load report";
        if (!localDisplayable || fromList?.documentPdf) setError(message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [tenantSlug, auditId, accessToken, offline, userId]);

  const schemaReady = useMemo(() => {
    if (!audit?.template?.schema) return false;
    const normalized = normalizeFormSchema(audit.template.schema);
    return Boolean(normalized.sections?.length || normalized.fields?.length);
  }, [audit]);

  const reportPdfOrientation = useMemo(() => {
    if (!audit?.template?.schema) return "landscape" as const;
    const schema = normalizeFormSchema(audit.template.schema);
    const widestGrid = (schema.sections || []).reduce(
      (maxColumns, section) =>
        section.type === "grid"
          ? Math.max(maxColumns, section.columns.length)
          : maxColumns,
      0,
    );
    return recommendedPdfOrientationForColumns(widestGrid);
  }, [audit]);

  if (!tenantSlug || !auditId) {
    return (
      <div className="rounded-md border border-foreground/20 p-4 text-sm">
        <p>Report link is incomplete.</p>
        <Link href="/workspace" className="mt-2 inline-block underline">
          Back to workspace
        </Link>
      </div>
    );
  }

  if (loading && !audit) {
    return (
      <div className="flex items-center gap-2 rounded-md border border-foreground/20 bg-foreground/5 px-3 py-4 text-sm text-foreground/70">
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading report…
      </div>
    );
  }

  // Schema may still be enriching, but never spin forever — AuditReportDisplay
  // already falls back to a key/value payload view when schema is missing.
  if (audit && !schemaReady && loading) {
    return (
      <div className="flex items-center gap-2 rounded-md border border-foreground/20 bg-foreground/5 px-3 py-4 text-sm text-foreground/70">
        <Loader2 className="h-4 w-4 animate-spin" />
        Preparing report…
      </div>
    );
  }

  if (!audit) {
    return (
      <div className="flex flex-col gap-3">
        <div className="rounded-md border border-foreground/20 bg-background p-4 text-sm text-foreground/70">
          {error || "Report not available on this device yet."}
        </div>
        <Link href={buildTenantHref(tenantSlug, "audits")} className="text-sm underline">
          Back to stored forms
        </Link>
      </div>
    );
  }

  if (audit.documentPdf) {
    return (
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-lg font-semibold">{audit.template.title}</h1>
            <p className="text-xs text-foreground/60">{audit.documentFilename || "Completed PDF"}{audit.archivePending ? " · Waiting for Google Drive" : ""}</p>
          </div>
          {documentPdfUrl ? <button type="button" onClick={() => { void fetch(documentPdfUrl).then((response) => response.blob()).then((blob) => downloadSubmittedPdf(blob, audit.documentFilename || "submitted-form.pdf")); }} className="inline-flex h-9 items-center rounded-md bg-foreground px-3 text-sm font-medium text-background">Download PDF</button> : null}
        </div>
        {documentPdfUrl ? (
          <SubmittedPdfPreview url={documentPdfUrl} />
        ) : (
          <div className="rounded-md border border-foreground/20 bg-background p-4 text-sm text-foreground/70">
            {offline ? "This PDF is not saved on this device. Reconnect to open it." : error || "Loading submitted PDF…"}
          </div>
        )}
        <Link href={buildTenantHref(tenantSlug, "audits")} className="self-start text-sm underline">Back to submitted forms</Link>
      </div>
    );
  }

  const schema = audit.template.schema;
  const title = schema?.title || audit.template.title;
  const evidencePhotos = collectReportEvidencePhotos(schema, audit.payload);

  return (
    <div className="flex flex-col gap-4">
      <ReportSnapshotCacheWriter
        tenantSlug={tenantSlug}
        auditId={auditId}
        title={title}
        status={audit.status}
        createdAt={audit.createdAt}
        tenantName={audit.tenant.name}
        templateId={audit.templateId}
        payload={audit.payload}
        schema={schema}
      />
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        <Link
          href={buildTenantHref(tenantSlug, "audits")}
          className="inline-flex h-9 items-center justify-center rounded-md border border-foreground/20 px-3 text-sm"
        >
          Back to stored forms
        </Link>
        <Link
          href={`/workspace/forms?tenantSlug=${encodeURIComponent(tenantSlug)}`}
          className="inline-flex h-9 items-center justify-center rounded-md border border-foreground/20 px-3 text-sm"
        >
          Workspace
        </Link>
        <PdfGeneratorButton
          formTitle={title}
          tenantSlug={tenantSlug}
          evidencePhotos={evidencePhotos}
          defaultOrientation={reportPdfOrientation}
        />
      </div>
      <AuditReportDisplay audit={audit} tenantSlug={tenantSlug} auditId={auditId} />
    </div>
  );
}
