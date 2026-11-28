-- ==============================================================================
-- Nexus ERP — 0029_no_record_limits.sql
-- 1) Bill, return, challan and batch numbers no longer run out. Before, number
--    10,000 of a series was cut to four digits, repeated an earlier number and
--    stopped billing for the rest of the financial year.
-- 2) The PDF catalogue can list every product.
-- ==============================================================================

-- A GST document number holds at most 16 characters. The usual form is
-- PREFIX/26-27/0042. When a long series no longer fits, it becomes
-- PREFIX26/10000 (one slash, so it can never match an earlier number).
CREATE OR REPLACE FUNCTION public.format_doc_number(p_prefix TEXT, p_fy TEXT, p_seq BIGINT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_seq TEXT := CASE WHEN p_seq < 10000 THEN LPAD(p_seq::text, 4, '0') ELSE p_seq::text END;
  v_doc TEXT := UPPER(p_prefix) || '/' || p_fy || '/' || v_seq;
BEGIN
  IF char_length(v_doc) > 16 THEN
    v_doc := UPPER(p_prefix) || LEFT(p_fy, 2) || '/' || v_seq;
  END IF;
  IF char_length(v_doc) > 16 THEN
    RAISE EXCEPTION 'Document number % is longer than 16 characters. Use a shorter branch code.', v_doc;
  END IF;
  RETURN v_doc;
END;
$$;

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
BEGIN
  IF NOT public.is_platform_admin() AND p_tenant_id IS DISTINCT FROM public.current_tenant_id() THEN
    RAISE EXCEPTION 'tenant mismatch';
  END IF;

  INSERT INTO public.branch_counters (tenant_id, branch_id, fy_code, doc_type, last_seq)
  VALUES (p_tenant_id, p_branch_id, v_fy, p_doc_type, 1)
  ON CONFLICT (branch_id, fy_code, doc_type)
  DO UPDATE SET last_seq = public.branch_counters.last_seq + 1
  RETURNING last_seq INTO v_seq;

  RETURN public.format_doc_number(p_series_prefix, v_fy, v_seq);
END;
$$;

CREATE OR REPLACE FUNCTION public.public_catalogue_products(
  p_tenant_id UUID,
  p_only_new_arrival BOOLEAN DEFAULT false,
  p_price_mode TEXT DEFAULT 'retail'
)
RETURNS TABLE (
  product_id UUID,
  model_code TEXT,
  name TEXT,
  category TEXT,
  brand TEXT,
  description TEXT,
  is_new_arrival BOOLEAN,
  primary_image_key TEXT,
  display_price NUMERIC,
  variants JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_mode TEXT := CASE
    WHEN p_price_mode IN ('retail', 'wholesale', 'hide') THEN p_price_mode
    ELSE 'retail'
  END;
  v_stock_enabled BOOLEAN;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.tenants t
    WHERE t.id = p_tenant_id
      AND t.status = 'active'
      AND (public.is_feature_enabled(t.id, 'pdf_catalogue_export') OR public.is_feature_enabled(t.id, 'public_website_cms'))
  ) THEN
    RETURN;
  END IF;

  v_stock_enabled := public.is_feature_enabled(p_tenant_id, 'dynamic_stock_matrix');

  RETURN QUERY
  SELECT
    pr.id AS product_id,
    pr.model_code,
    pr.name,
    pr.category,
    pr.brand,
    pr.description,
    pr.is_new_arrival,
    pr.primary_image_key,
    CASE
      WHEN v_mode = 'hide' THEN NULL
      WHEN v_mode = 'wholesale' THEN (SELECT MIN(v.wholesale_price) FROM public.product_variants v WHERE v.product_id = pr.id AND v.is_active = true)
      ELSE (SELECT MIN(v.selling_price) FROM public.product_variants v WHERE v.product_id = pr.id AND v.is_active = true)
    END AS display_price,
    COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'id', v.id,
          'sku', v.sku,
          'attributes', v.attributes,
          'display_price', CASE
            WHEN v_mode = 'wholesale' THEN v.wholesale_price
            WHEN v_mode = 'retail' THEN v.selling_price
            ELSE NULL
          END,
          'in_stock', CASE
            WHEN NOT v_stock_enabled THEN true
            ELSE COALESCE((SELECT SUM(bs.quantity) > 0 FROM public.branch_stock bs WHERE bs.variant_id = v.id AND bs.tenant_id = p_tenant_id), false)
          END
        )
        ORDER BY v.sku
      )
      FROM public.product_variants v
      WHERE v.product_id = pr.id AND v.is_active = true
    ), '[]'::jsonb) AS variants
  FROM public.products pr
  WHERE pr.tenant_id = p_tenant_id
    AND pr.is_active = true
    AND (NOT p_only_new_arrival OR pr.is_new_arrival = true)
  ORDER BY pr.is_new_arrival DESC, pr.updated_at DESC
  -- The web app prints the first 150; the Windows app prints every product.
  LIMIT 100000;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_invoice_atomic(p_tenant_id uuid, p_payload jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_idem UUID := NULLIF(p_payload->>'idempotency_key', '')::uuid;
  v_existing UUID;
  v_draft_id UUID := NULLIF(p_payload->>'draft_id', '')::uuid;
  v_branch_id UUID := (p_payload->>'branch_id')::uuid;
  v_branch_code TEXT;
  v_branch_ro BOOLEAN;
  v_inv_type TEXT := COALESCE(p_payload->>'invoice_type', 'sale');
  v_customer_id UUID := NULLIF(p_payload->>'customer_id', '')::uuid;
  v_actor_id UUID := NULLIF(p_payload->>'created_by', '')::uuid;
  v_is_draft BOOLEAN := COALESCE((p_payload->>'is_draft')::boolean, false);
  v_is_offline BOOLEAN := (p_payload->'offline') IS NOT NULL AND (p_payload->'offline') <> 'null'::jsonb;
  v_device_id UUID;
  v_device_no INT;
  v_device_seq INT;
  v_last_dev_seq INT;
  v_inv_number TEXT := NULL;
  v_stock_active BOOLEAN;
  v_allow_neg BOOLEAN := false;
  v_tax_cfg JSONB;
  v_item JSONB;
  v_pay JSONB;
  v_variant_id UUID;
  v_qty NUMERIC(14,3);
  v_new_bal NUMERIC(14,3);
  v_avg_cost NUMERIC(14,4);
  v_has_oversold BOOLEAN := false;
  v_item_oversold BOOLEAN := false;
  v_invoice_id UUID;
  v_grand_total NUMERIC(14,2) := COALESCE((p_payload->>'grand_total')::numeric, 0);
  v_paid_amount NUMERIC(14,2) := COALESCE((p_payload->>'paid_amount')::numeric, 0);
  v_credit_redeem NUMERIC(14,2) := COALESCE((p_payload->>'credit_redeemed')::numeric, 0);
  v_due_amount NUMERIC(14,2);
  v_status TEXT;
  v_cust_credit NUMERIC(14,2);
  v_line_no BIGINT;
BEGIN
  IF NOT public.is_platform_admin() AND p_tenant_id IS DISTINCT FROM public.current_tenant_id() THEN
    RAISE EXCEPTION 'tenant mismatch';
  END IF;

  IF v_idem IS NOT NULL THEN
    SELECT id INTO v_existing FROM public.invoices WHERE idempotency_key = v_idem AND tenant_id = p_tenant_id;
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  SELECT code, is_read_only INTO v_branch_code, v_branch_ro
  FROM public.branches WHERE id = v_branch_id AND tenant_id = p_tenant_id;
  IF v_branch_code IS NULL THEN RAISE EXCEPTION 'Branch not found'; END IF;
  IF v_branch_ro THEN RAISE EXCEPTION 'Branch is read-only due to branch quota limit'; END IF;

  SELECT tax_config INTO v_tax_cfg FROM public.tenants WHERE id = p_tenant_id;
  -- Every finalized bill (GST Bill and Normal Bill) takes goods out of the shop.
  v_stock_active := public.is_feature_enabled(p_tenant_id, 'auto_stock_and_alerts')
                    AND NOT v_is_draft;
  v_allow_neg := v_is_offline OR COALESCE((v_tax_cfg->>'allow_negative_stock')::boolean, false);

  -- Number allocation (NULL for drafts)
  IF NOT v_is_draft THEN
    IF v_is_offline THEN
      v_device_id := (p_payload->'offline'->>'device_id')::uuid;
      v_device_seq := (p_payload->'offline'->>'device_seq')::int;
      SELECT device_no, last_seq INTO v_device_no, v_last_dev_seq
      FROM public.devices WHERE id = v_device_id AND branch_id = v_branch_id AND tenant_id = p_tenant_id AND is_active = true
      FOR UPDATE;
      IF v_device_no IS NULL THEN RAISE EXCEPTION 'Offline device not active'; END IF;
      IF v_device_seq <= v_last_dev_seq THEN RAISE EXCEPTION 'Duplicate or stale offline device sequence'; END IF;
      UPDATE public.devices SET last_seq = v_device_seq, last_seen_at = now() WHERE id = v_device_id;
      v_inv_number := public.format_doc_number(v_branch_code || v_device_no::text, public.current_ist_fy_code(), v_device_seq);
    ELSE
      v_inv_number := public.next_doc_number(
        p_tenant_id,
        v_branch_id,
        CASE WHEN v_inv_type = 'estimate_bill_of_supply' THEN 'estimate' ELSE 'sale' END,
        CASE WHEN v_inv_type = 'estimate_bill_of_supply' THEN v_branch_code || 'E' ELSE v_branch_code END
      );
    END IF;
  END IF;

  v_due_amount := GREATEST(0, v_grand_total - v_paid_amount - v_credit_redeem);
  IF v_is_draft THEN
    v_status := 'draft';
  ELSIF v_due_amount = 0 THEN
    v_status := 'paid';
  ELSIF (v_paid_amount + v_credit_redeem) > 0 THEN
    v_status := 'partial';
  ELSE
    v_status := 'unpaid';
  END IF;

  IF v_customer_id IS NOT NULL AND NOT v_is_draft THEN
    SELECT credit_balance INTO v_cust_credit FROM public.customers
    WHERE id = v_customer_id AND tenant_id = p_tenant_id FOR UPDATE;
    IF v_credit_redeem > COALESCE(v_cust_credit, 0) THEN
      RAISE EXCEPTION 'Insufficient customer credit balance';
    END IF;
    UPDATE public.customers
    SET current_due = current_due + v_due_amount,
        credit_balance = credit_balance - v_credit_redeem
    WHERE id = v_customer_id AND tenant_id = p_tenant_id;
  END IF;

  IF v_draft_id IS NOT NULL THEN
    SELECT id INTO v_invoice_id
    FROM public.invoices
    WHERE id = v_draft_id AND tenant_id = p_tenant_id AND status = 'draft'
    FOR UPDATE;
    IF v_invoice_id IS NULL THEN
      RAISE EXCEPTION 'Draft invoice not found or already finalized';
    END IF;

    DELETE FROM public.invoice_items WHERE invoice_id = v_draft_id AND tenant_id = p_tenant_id;
    DELETE FROM public.invoice_payments WHERE invoice_id = v_draft_id AND tenant_id = p_tenant_id;
    UPDATE public.invoices SET
      invoice_number = v_inv_number,
      invoice_type = v_inv_type,
      customer_id = v_customer_id,
      customer_snapshot = COALESCE(p_payload->'customer_snapshot', '{}'::jsonb),
      tax_mode = COALESCE(p_payload->>'tax_mode', 'inclusive'),
      supply_type = COALESCE(p_payload->>'supply_type', 'intra_state'),
      subtotal = COALESCE((p_payload->>'subtotal')::numeric, 0),
      discount_type = NULLIF(p_payload->>'discount_type', ''),
      discount_value = COALESCE((p_payload->>'discount_value')::numeric, 0),
      discount_amount = COALESCE((p_payload->>'discount_amount')::numeric, 0),
      taxable_amount = COALESCE((p_payload->>'taxable_amount')::numeric, 0),
      cgst_amount = COALESCE((p_payload->>'cgst_amount')::numeric, 0),
      sgst_amount = COALESCE((p_payload->>'sgst_amount')::numeric, 0),
      igst_amount = COALESCE((p_payload->>'igst_amount')::numeric, 0),
      round_off = COALESCE((p_payload->>'round_off')::numeric, 0),
      grand_total = v_grand_total,
      paid_amount = v_paid_amount,
      due_amount = v_due_amount,
      credit_redeemed = v_credit_redeem,
      status = v_status,
      idempotency_key = COALESCE(v_idem, idempotency_key),
      eway_bill_no = NULLIF(p_payload->>'eway_bill_no', ''),
      notes = NULLIF(p_payload->>'notes', '')
    WHERE id = v_draft_id AND tenant_id = p_tenant_id AND status = 'draft'
    RETURNING id INTO v_invoice_id;
  ELSE
    INSERT INTO public.invoices (
      tenant_id, branch_id, invoice_number, invoice_type, customer_id, customer_snapshot,
      tax_mode, supply_type, subtotal, discount_type, discount_value, discount_amount,
      taxable_amount, cgst_amount, sgst_amount, igst_amount, round_off, grand_total,
      paid_amount, due_amount, credit_redeemed, status, device_id, device_seq,
      offline_created_at, idempotency_key, eway_bill_no, template_id, notes, created_by
    ) VALUES (
      p_tenant_id, v_branch_id, v_inv_number, v_inv_type, v_customer_id,
      COALESCE(p_payload->'customer_snapshot', '{}'::jsonb),
      COALESCE(p_payload->>'tax_mode', 'inclusive'),
      COALESCE(p_payload->>'supply_type', 'intra_state'),
      COALESCE((p_payload->>'subtotal')::numeric, 0),
      NULLIF(p_payload->>'discount_type', ''),
      COALESCE((p_payload->>'discount_value')::numeric, 0),
      COALESCE((p_payload->>'discount_amount')::numeric, 0),
      COALESCE((p_payload->>'taxable_amount')::numeric, 0),
      COALESCE((p_payload->>'cgst_amount')::numeric, 0),
      COALESCE((p_payload->>'sgst_amount')::numeric, 0),
      COALESCE((p_payload->>'igst_amount')::numeric, 0),
      COALESCE((p_payload->>'round_off')::numeric, 0),
      v_grand_total, v_paid_amount, v_due_amount, v_credit_redeem, v_status,
      v_device_id, v_device_seq,
      NULLIF(p_payload->'offline'->>'offline_created_at', '')::timestamptz,
      v_idem, NULLIF(p_payload->>'eway_bill_no', ''),
      NULLIF(p_payload->>'template_id', '')::uuid,
      NULLIF(p_payload->>'notes', ''), v_actor_id
    )
    RETURNING id INTO v_invoice_id;
  END IF;

  -- Deterministic ORDER BY variant_id ASC prevents deadlocks
  FOR v_item, v_line_no IN
    SELECT value, ordinality FROM jsonb_array_elements(p_payload->'items') WITH ORDINALITY AS t(value, ordinality)
    ORDER BY NULLIF(value->>'variant_id', '') ASC NULLS LAST, ordinality
  LOOP
    v_variant_id := NULLIF(v_item->>'variant_id', '')::uuid;
    v_qty := (v_item->>'qty')::numeric;
    v_avg_cost := COALESCE((v_item->>'cost_price_snapshot')::numeric, 0);
    v_item_oversold := false;

    IF v_variant_id IS NOT NULL THEN
      SELECT avg_cost INTO v_avg_cost FROM public.product_variants WHERE id = v_variant_id AND tenant_id = p_tenant_id;
      IF v_stock_active THEN
        v_new_bal := public.apply_stock_delta(
          p_tenant_id, v_branch_id, v_variant_id, -v_qty, 'sale', 'invoice', v_invoice_id, v_actor_id, v_allow_neg, NULL, NULL
        );
        IF v_new_bal < 0 THEN
          v_item_oversold := true;
          v_has_oversold := true;
        END IF;
      END IF;
    END IF;

    INSERT INTO public.invoice_items (
      tenant_id, invoice_id, variant_id, product_name, sku, variant_attributes, hsn_code,
      qty, unit_price, cost_price_snapshot, discount_amount, taxable_value, gst_rate,
      cgst, sgst, igst, line_total, oversold, line_no
    ) VALUES (
      p_tenant_id, v_invoice_id, v_variant_id, v_item->>'product_name', NULLIF(v_item->>'sku', ''),
      COALESCE(v_item->'variant_attributes', '{}'::jsonb), NULLIF(v_item->>'hsn_code', ''),
      v_qty, (v_item->>'unit_price')::numeric, COALESCE(v_avg_cost, 0),
      COALESCE((v_item->>'discount_amount')::numeric, 0),
      COALESCE((v_item->>'taxable_value')::numeric, 0),
      COALESCE((v_item->>'gst_rate')::numeric, 0),
      COALESCE((v_item->>'cgst')::numeric, 0),
      COALESCE((v_item->>'sgst')::numeric, 0),
      COALESCE((v_item->>'igst')::numeric, 0),
      COALESCE((v_item->>'line_total')::numeric, 0),
      v_item_oversold,
      v_line_no
    );
  END LOOP;

  IF v_has_oversold THEN
    UPDATE public.invoices SET has_oversold = true WHERE id = v_invoice_id AND tenant_id = p_tenant_id;
  END IF;

  IF NOT v_is_draft AND (p_payload->'payments') IS NOT NULL THEN
    FOR v_pay IN SELECT value FROM jsonb_array_elements(p_payload->'payments') AS t(value)
    LOOP
      IF COALESCE((v_pay->>'amount')::numeric, 0) > 0 THEN
        INSERT INTO public.invoice_payments (tenant_id, invoice_id, mode, amount, reference_no, recorded_by)
        VALUES (p_tenant_id, v_invoice_id, v_pay->>'mode', (v_pay->>'amount')::numeric, NULLIF(v_pay->>'reference_no', ''), v_actor_id);
      END IF;
    END LOOP;
  END IF;

  RETURN v_invoice_id;
END;
$function$;
