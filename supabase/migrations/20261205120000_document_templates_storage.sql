INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'document-templates',
  'document-templates',
  false,
  10485760,
  ARRAY['application/pdf']::text[]
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'document-submissions',
  'document-submissions',
  false,
  20971520,
  ARRAY['application/pdf']::text[]
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS document_templates_select_member ON storage.objects;
CREATE POLICY document_templates_select_member
ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id = 'document-templates'
  AND EXISTS (
    SELECT 1 FROM public.tenant_members tm
    WHERE tm.tenant_id::text = (storage.foldername(name))[1]
      AND tm.user_id = auth.uid()
  )
);

DROP POLICY IF EXISTS document_templates_insert_member ON storage.objects;
CREATE POLICY document_templates_insert_member
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'document-templates'
  AND EXISTS (
    SELECT 1 FROM public.tenant_members tm
    WHERE tm.tenant_id::text = (storage.foldername(name))[1]
      AND tm.user_id = auth.uid()
  )
);

DROP POLICY IF EXISTS document_templates_update_member ON storage.objects;
CREATE POLICY document_templates_update_member
ON storage.objects FOR UPDATE TO authenticated
USING (
  bucket_id = 'document-templates'
  AND EXISTS (
    SELECT 1 FROM public.tenant_members tm
    WHERE tm.tenant_id::text = (storage.foldername(name))[1]
      AND tm.user_id = auth.uid()
  )
)
WITH CHECK (
  bucket_id = 'document-templates'
  AND EXISTS (
    SELECT 1 FROM public.tenant_members tm
    WHERE tm.tenant_id::text = (storage.foldername(name))[1]
      AND tm.user_id = auth.uid()
  )
);

DROP POLICY IF EXISTS document_templates_delete_member ON storage.objects;
CREATE POLICY document_templates_delete_member
ON storage.objects FOR DELETE TO authenticated
USING (
  bucket_id = 'document-templates'
  AND EXISTS (
    SELECT 1 FROM public.tenant_members tm
    WHERE tm.tenant_id::text = (storage.foldername(name))[1]
      AND tm.user_id = auth.uid()
  )
);

CREATE TABLE IF NOT EXISTS public.document_submission_archives (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  template_id uuid NOT NULL REFERENCES public.form_templates(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'uploaded')),
  storage_key text,
  drive_file_id text,
  filename text NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-fA-F0-9]{64}$'),
  submitted_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  uploaded_at timestamptz,
  CHECK ((status = 'queued' AND storage_key IS NOT NULL) OR (status = 'uploaded' AND drive_file_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS document_submission_archives_tenant_date_idx
ON public.document_submission_archives (tenant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS document_submission_archives_queued_idx
ON public.document_submission_archives (tenant_id, created_at)
WHERE status = 'queued';

ALTER TABLE public.document_submission_archives ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS document_submission_archives_member_read ON public.document_submission_archives;
CREATE POLICY document_submission_archives_member_read
ON public.document_submission_archives FOR SELECT TO authenticated
USING (public.iso_tenant_membership_exists(tenant_id));
