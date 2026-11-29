-- ==============================================================================
-- Nexus ERP — 0031_web_bill_limit.sql
-- Web app businesses can make a set number of bills in a financial year
-- (April to March): Tier 1 1,000, Tier 2 2,000, Tier 3 3,000, Tier 4 4,000.
-- The Super Admin can give any business its own number. Windows app businesses
-- keep their bills on their own PC and have no limit.
-- ==============================================================================

ALTER TABLE public.tier_definitions ADD COLUMN IF NOT EXISTS default_max_bills_per_year INTEGER;

UPDATE public.tier_definitions
SET default_max_bills_per_year = CASE tier_key
  WHEN 'tier_1' THEN 1000
  WHEN 'tier_2' THEN 2000
  WHEN 'tier_3' THEN 3000
  WHEN 'tier_4' THEN 4000
  ELSE default_max_bills_per_year
END;

-- NULL means "the plan's number".
ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS max_bills_per_year INTEGER
    CHECK (max_bills_per_year IS NULL OR max_bills_per_year >= 0);

CREATE INDEX IF NOT EXISTS idx_invoices_offline ON public.invoices (tenant_id)
  WHERE device_id IS NOT NULL;

-- The limit that applies now, or NULL when there is none (Windows app).
CREATE OR REPLACE FUNCTION public.bill_limit(p_tenant_id UUID)
RETURNS INTEGER
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.is_platform_admin() AND p_tenant_id IS DISTINCT FROM public.current_tenant_id() THEN
    RAISE EXCEPTION 'tenant mismatch';
  END IF;
  RETURN (
    SELECT COALESCE(t.max_bills_per_year, td.default_max_bills_per_year)
    FROM public.tenants t
    LEFT JOIN public.tier_definitions td ON td.tier_key = t.tier
    WHERE t.id = p_tenant_id AND t.app_channel = 'web'
  );
END;
$$;

-- GST and Normal bills made this financial year. It counts the bill numbers given
-- out, so deleting or cancelling a bill does not make room for another one.
-- Returns (credit notes) and held bills are not counted.
CREATE OR REPLACE FUNCTION public.bills_used_this_year(p_tenant_id UUID)
RETURNS INTEGER
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_fy TEXT := public.current_ist_fy_code();
BEGIN
  IF NOT public.is_platform_admin() AND p_tenant_id IS DISTINCT FROM public.current_tenant_id() THEN
    RAISE EXCEPTION 'tenant mismatch';
  END IF;
  RETURN (
    SELECT COALESCE(SUM(last_seq), 0)::int FROM public.branch_counters
    WHERE tenant_id = p_tenant_id AND fy_code = v_fy AND doc_type IN ('sale', 'estimate')
  ) + (
    -- Bills made while offline carry their own device numbers.
    SELECT COUNT(*)::int FROM public.invoices
    WHERE tenant_id = p_tenant_id AND device_id IS NOT NULL AND split_part(invoice_number, '/', 2) = v_fy
  );
END;
$$;

-- Same numbering as before, refusing a new bill number once the year's bills are used.
CREATE OR REPLACE FUNCTION public.next_doc_number(
  p_tenant_id UUID,
  p_branch_id UUID,
  p_doc_type TEXT,
  p_series_prefix TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_fy TEXT := public.current_ist_fy_code();
  v_seq INT;
  v_limit INT;
BEGIN
  IF NOT public.is_platform_admin() AND p_tenant_id IS DISTINCT FROM public.current_tenant_id() THEN
    RAISE EXCEPTION 'tenant mismatch';
  END IF;

  INSERT INTO public.branch_counters (tenant_id, branch_id, fy_code, doc_type, last_seq)
  VALUES (p_tenant_id, p_branch_id, v_fy, p_doc_type, 1)
  ON CONFLICT (branch_id, fy_code, doc_type)
  DO UPDATE SET last_seq = public.branch_counters.last_seq + 1
  RETURNING last_seq INTO v_seq;

  -- The replacement bill of an exchange is let through, so returns keep working.
  -- The server sets that switch itself; nothing sent by a browser can.
  IF p_doc_type IN ('sale', 'estimate')
     AND COALESCE(current_setting('app.exchange_bill', true), '') <> 'true' THEN
    v_limit := public.bill_limit(p_tenant_id);
    -- The count already includes this number; refusing it also undoes it.
    IF v_limit IS NOT NULL AND public.bills_used_this_year(p_tenant_id) > v_limit THEN
      RAISE EXCEPTION 'Bill limit reached: this account can make % bills from April to March. Ask your administrator to raise the limit or upgrade your plan.', v_limit;
    END IF;
  END IF;

  RETURN public.format_doc_number(p_series_prefix, v_fy, v_seq);
END;
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nexus_app') THEN
    GRANT EXECUTE ON FUNCTION public.bill_limit(UUID), public.bills_used_this_year(UUID) TO nexus_app;
  END IF;
END
$$;
