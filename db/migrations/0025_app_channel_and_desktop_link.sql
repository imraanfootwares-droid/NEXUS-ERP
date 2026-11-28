-- Migration 0025: Web app vs Windows app customers, cloud-linked desktop PCs,
-- Super Admin "extra days", and Super Admin assigned passwords that reach the PC.

ALTER TABLE public.tenants
  -- Which product this business uses. Existing businesses stay on the web app;
  -- the Super Admin can switch any of them from the customer panel.
  ADD COLUMN IF NOT EXISTS app_channel TEXT NOT NULL DEFAULT 'web'
    CHECK (app_channel IN ('web', 'desktop')),
  -- Windows PC linked to this business (desktop channel only).
  ADD COLUMN IF NOT EXISTS desktop_machine_id TEXT,
  ADD COLUMN IF NOT EXISTS desktop_device_token_hash TEXT,
  -- Token of a PC that was unlinked, so it can be told to lock on its next check.
  ADD COLUMN IF NOT EXISTS desktop_revoked_token_hash TEXT,
  ADD COLUMN IF NOT EXISTS desktop_last_seen_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS desktop_app_version TEXT,
  -- Super Admin granted extra time after the renewal date.
  ADD COLUMN IF NOT EXISTS grace_until TIMESTAMPTZ;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS password_set_by_admin_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_tenants_app_channel ON public.tenants (app_channel);
CREATE INDEX IF NOT EXISTS idx_tenants_desktop_machine ON public.tenants (desktop_machine_id)
  WHERE desktop_machine_id IS NOT NULL;
