CREATE TABLE IF NOT EXISTS public.industry_sectors (
  code text PRIMARY KEY,
  name text NOT NULL UNIQUE,
  description text,
  core_iso_standards text[] NOT NULL DEFAULT '{}',
  sort_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.industry_sectors (code, name, description, core_iso_standards, sort_order)
VALUES
  ('mining_quarrying', 'Mining & Quarrying', 'Contractors & operators', ARRAY['ISO 45001', 'ISO 14001'], 10),
  ('manufacturing_food_processing', 'Manufacturing & Food Processing', 'Manufacturers, processors & packers', ARRAY['ISO 9001', 'ISO 22000'], 20),
  ('construction_engineering', 'Construction & Engineering', 'Construction, civil & engineering services', ARRAY['ISO 45001', 'ISO 9001'], 30),
  ('other', 'Other / Not listed', 'Tell us the sector your organisation works in', ARRAY[]::text[], 100)
ON CONFLICT (code) DO UPDATE SET
  name = EXCLUDED.name,
  description = EXCLUDED.description,
  core_iso_standards = EXCLUDED.core_iso_standards,
  sort_order = EXCLUDED.sort_order,
  updated_at = now();

CREATE TABLE IF NOT EXISTS public.tenant_sectors (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  sector_code text NOT NULL REFERENCES public.industry_sectors(code),
  custom_label text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, sector_code),
  CONSTRAINT tenant_sectors_custom_label_only_for_other
    CHECK (custom_label IS NULL OR sector_code = 'other')
);

CREATE INDEX IF NOT EXISTS tenant_sectors_sector_code_idx
  ON public.tenant_sectors(sector_code, tenant_id);

ALTER TABLE public.industry_sectors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_sectors ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS industry_sectors_select_active ON public.industry_sectors;
CREATE POLICY industry_sectors_select_active
  ON public.industry_sectors FOR SELECT TO authenticated
  USING (is_active);

DROP POLICY IF EXISTS tenant_sectors_select_member ON public.tenant_sectors;
CREATE POLICY tenant_sectors_select_member
  ON public.tenant_sectors FOR SELECT TO authenticated
  USING (public.iso_tenant_membership_exists(tenant_id));

GRANT SELECT ON public.industry_sectors TO authenticated;
GRANT SELECT ON public.tenant_sectors TO authenticated;

COMMENT ON TABLE public.industry_sectors IS
  'Selectable industry sectors and recommended core ISO standards for new brands.';
COMMENT ON TABLE public.tenant_sectors IS
  'Industry sectors selected by a tenant; existing tenants may have no rows.';
