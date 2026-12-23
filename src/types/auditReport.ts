import type { FormSchemaV1 } from "@/types/forms";
import type { HtmlDocumentTemplateV1 } from "@/types/htmlDocument";

export type AuditReportData = {
  id: string;
  status: string;
  createdAt: string;
  payload: Record<string, unknown>;
  tenant: { name: string; slug: string; logoUrl: string | null };
  template: { title: string; schema: FormSchemaV1 | HtmlDocumentTemplateV1 | null };
  /** Used to hydrate schema from offline template cache when API omits it. */
  templateId?: string;
  /** This report is a final PDF file instead of a captured form payload. */
  documentPdf?: boolean;
  documentFilename?: string;
  archivePending?: boolean;
};
