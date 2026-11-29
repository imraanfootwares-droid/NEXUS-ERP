-- ==============================================================================
-- Nexus ERP — 0030_windows_online_catalogue.sql
-- A Windows app business can publish a small, capped catalogue on the website.
-- Its products stay on its PC; only the published copy is kept here. The feature
-- follows "Live Website" (Tier 4, or switched on by the Super Admin), and the
-- Super Admin sets how many products each business may publish.
-- ==============================================================================

ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS online_catalogue_limit INTEGER NOT NULL DEFAULT 50
    CHECK (online_catalogue_limit BETWEEN 0 AND 500);

-- One row per business: publishing again replaces it, so it cannot grow.
CREATE TABLE IF NOT EXISTS public.online_catalogues (
  tenant_id UUID PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  whatsapp TEXT NOT NULL CHECK (char_length(whatsapp) BETWEEN 8 AND 20),
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  published_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.online_catalogues ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.online_catalogues FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS online_catalogues_isolation ON public.online_catalogues;
CREATE POLICY online_catalogues_isolation ON public.online_catalogues
  USING (public.is_platform_admin() OR tenant_id = public.current_tenant_id())
  WITH CHECK (public.is_platform_admin() OR tenant_id = public.current_tenant_id());

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexus_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.online_catalogues TO nexus_app;
  END IF;
END
$$;
