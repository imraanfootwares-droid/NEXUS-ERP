-- Migration 0021: Per-tenant custom yearly renewal pricing, per-user last_login_at,
-- and Super Admin global support contact configuration.

ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS yearly_renewal_price NUMERIC(12, 2) CHECK (yearly_renewal_price IS NULL OR yearly_renewal_price >= 0),
  ADD COLUMN IF NOT EXISTS renewal_notes TEXT,
  ADD COLUMN IF NOT EXISTS desktop_machine_code TEXT;

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;

-- Keep auth_record_login_attempt tracking last_login_at on successful sign-in
CREATE OR REPLACE FUNCTION public.auth_record_login_attempt(
  p_user_id UUID,
  p_success BOOLEAN
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_success THEN
    UPDATE public.profiles
    SET failed_login_count = 0,
        locked_until = NULL,
        last_login_at = now()
    WHERE id = p_user_id;
  ELSE
    UPDATE public.profiles
    SET failed_login_count = failed_login_count + 1,
        locked_until = CASE WHEN failed_login_count + 1 >= 5 THEN now() + interval '15 minutes' ELSE locked_until END
    WHERE id = p_user_id;
  END IF;
END;
$$;

-- Seed default Super Admin support contact record if absent
INSERT INTO public.platform_settings (key, value)
VALUES (
  'support_contact',
  jsonb_build_object(
    'support_name', 'Nexus ERP Support',
    'support_phone', '',
    'support_whatsapp', '',
    'support_email', '',
    'payment_upi', ''
  )
)
ON CONFLICT (key) DO NOTHING;
