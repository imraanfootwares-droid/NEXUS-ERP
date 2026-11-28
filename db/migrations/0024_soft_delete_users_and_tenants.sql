-- Migration 0024: Soft Delete for Tenants (Workspaces) and Users (Profiles)
-- Preserves 100% of business data, bills, stock, and audit history with 1-click Super Admin restore.

ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_tenants_deleted_at ON public.tenants (deleted_at);
CREATE INDEX IF NOT EXISTS idx_profiles_deleted_at ON public.profiles (deleted_at);

-- Prevent soft-deleted users or users belonging to soft-deleted workspaces from authenticating
CREATE OR REPLACE FUNCTION public.auth_find_user(
  p_identifier TEXT,
  p_tenant_slug TEXT DEFAULT NULL
)
RETURNS TABLE (
  id UUID,
  tenant_id UUID,
  is_platform_admin BOOLEAN,
  role TEXT,
  full_name TEXT,
  email TEXT,
  username TEXT,
  password_hash TEXT,
  session_version INT,
  failed_login_count INT,
  locked_until TIMESTAMPTZ,
  must_change_password BOOLEAN,
  is_active BOOLEAN,
  tenant_status TEXT,
  tenant_slug TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ident TEXT := LOWER(TRIM(p_identifier));
  v_slug TEXT := NULLIF(LOWER(TRIM(COALESCE(p_tenant_slug, ''))), '');
BEGIN
  IF position('/' IN v_ident) > 0 AND position('@' IN v_ident) = 0 THEN
    v_slug := split_part(v_ident, '/', 1);
    v_ident := split_part(v_ident, '/', 2);
  END IF;

  RETURN QUERY
  SELECT
    p.id, p.tenant_id, p.is_platform_admin, p.role, p.full_name,
    p.email, p.username, p.password_hash, p.session_version,
    p.failed_login_count, p.locked_until, p.must_change_password, p.is_active,
    t.status AS tenant_status, t.slug AS tenant_slug
  FROM public.profiles p
  LEFT JOIN public.tenants t ON t.id = p.tenant_id
  WHERE p.deleted_at IS NULL
    AND (p.tenant_id IS NULL OR t.deleted_at IS NULL)
    AND (
      (position('@' IN v_ident) > 0 AND LOWER(p.email) = v_ident)
      OR (position('@' IN v_ident) = 0 AND LOWER(p.username) = v_ident AND (v_slug IS NULL OR LOWER(t.slug) = v_slug))
    )
  LIMIT 2;
END;
$$;
