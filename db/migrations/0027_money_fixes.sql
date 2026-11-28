-- ==============================================================================
-- Nexus ERP — 0027_money_fixes.sql
-- 1) Money collected against a bill is now recorded on that bill. Before this,
--    only the customer's total was reduced and the payment was lost.
-- 2) Returning goods that were never paid for reduces what the customer owes.
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.collect_customer_due_atomic(
  p_tenant_id UUID,
  p_payload JSONB
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_customer_id UUID := (p_payload->>'customer_id')::uuid;
  v_invoice_id UUID := NULLIF(p_payload->>'invoice_id', '')::uuid;
  v_amount NUMERIC(14,2) := (p_payload->>'amount')::numeric;
  v_mode TEXT := p_payload->>'mode';
  v_actor_id UUID := NULLIF(p_payload->>'recorded_by', '')::uuid;
  v_pay_id UUID;
  v_due NUMERIC(14,2);
BEGIN
  IF NOT public.is_platform_admin() AND p_tenant_id IS DISTINCT FROM public.current_tenant_id() THEN
    RAISE EXCEPTION 'tenant mismatch';
  END IF;
  IF v_amount IS NULL OR v_amount <= 0 THEN
    RAISE EXCEPTION 'Enter an amount greater than 0';
  END IF;

  IF v_invoice_id IS NOT NULL THEN
    SELECT due_amount INTO v_due FROM public.invoices
    WHERE id = v_invoice_id AND tenant_id = p_tenant_id AND customer_id = v_customer_id
      AND status NOT IN ('draft', 'cancelled')
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Bill not found for this customer';
    END IF;
    IF v_amount > v_due THEN
      RAISE EXCEPTION 'Amount is more than the % still due on this bill', v_due;
    END IF;
  END IF;

  UPDATE public.customers SET current_due = GREATEST(0, current_due - v_amount)
  WHERE id = v_customer_id AND tenant_id = p_tenant_id;

  IF v_invoice_id IS NOT NULL THEN
    INSERT INTO public.invoice_payments (tenant_id, invoice_id, mode, amount, reference_no, recorded_by)
    VALUES (p_tenant_id, v_invoice_id, v_mode, v_amount, NULLIF(p_payload->>'reference_no', ''), v_actor_id)
    RETURNING id INTO v_pay_id;

    PERFORM set_config('app.allow_invoice_revision', 'true', true);
    UPDATE public.invoices
    SET paid_amount = paid_amount + v_amount,
        due_amount = due_amount - v_amount,
        status = CASE WHEN due_amount - v_amount <= 0 THEN 'paid' ELSE 'partial' END
    WHERE id = v_invoice_id AND tenant_id = p_tenant_id;
    PERFORM set_config('app.allow_invoice_revision', 'false', true);
  END IF;

  RETURN COALESCE(v_pay_id, v_customer_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.process_return_atomic(p_tenant_id UUID, p_payload JSONB)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_parent_id UUID := (p_payload->>'parent_invoice_id')::uuid;
  v_parent RECORD;
  v_branch_code TEXT;
  v_idem UUID := NULLIF(p_payload->>'idempotency_key', '')::uuid;
  v_existing UUID;
  v_actor_id UUID := NULLIF(p_payload->>'created_by', '')::uuid;
  v_cn_id UUID;
  v_cn_number TEXT;
  v_item JSONB;
  v_vid UUID;
  v_qty NUMERIC(14,3);
  v_sold_qty NUMERIC(14,3);
  v_ret_qty NUMERIC(14,3);
  v_cost_snap NUMERIC(14,4);
  v_credit_to_balance NUMERIC(14,2) := COALESCE((p_payload->>'credit_to_balance')::numeric, 0);
  v_stock_active BOOLEAN;
  v_total NUMERIC(14,2) := COALESCE((p_payload->>'grand_total')::numeric, 0);
  v_refund NUMERIC(14,2) := COALESCE((p_payload->>'refund_paid')::numeric, 0);
  v_offset NUMERIC(14,2) := 0;
BEGIN
  IF NOT public.is_platform_admin() AND p_tenant_id IS DISTINCT FROM public.current_tenant_id() THEN
    RAISE EXCEPTION 'tenant mismatch';
  END IF;

  IF v_idem IS NOT NULL THEN
    SELECT id INTO v_existing FROM public.invoices WHERE idempotency_key = v_idem AND tenant_id = p_tenant_id;
    IF v_existing IS NOT NULL THEN RETURN v_existing; END IF;
  END IF;

  SELECT * INTO v_parent FROM public.invoices WHERE id = v_parent_id AND tenant_id = p_tenant_id FOR UPDATE;
  IF v_parent IS NULL OR v_parent.status IN ('draft','cancelled') THEN
    RAISE EXCEPTION 'Parent invoice not eligible for return';
  END IF;

  -- Goods that were never paid for come off what the customer owes first; only
  -- the rest can be refunded or kept as credit. An exchange keeps the debt,
  -- because the replacement bill takes the returned goods' place.
  IF v_parent.customer_id IS NOT NULL
     AND NOT COALESCE((p_payload->>'is_exchange')::boolean, false)
     AND v_parent.due_amount > 0 THEN
    v_offset := LEAST(v_parent.due_amount, v_total);
  END IF;
  v_refund := GREATEST(0, LEAST(v_refund, v_total - v_offset));
  v_credit_to_balance := GREATEST(0, LEAST(v_credit_to_balance, v_total - v_offset));

  SELECT code INTO v_branch_code FROM public.branches WHERE id = v_parent.branch_id AND tenant_id = p_tenant_id;
  v_cn_number := public.next_doc_number(p_tenant_id, v_parent.branch_id, 'credit_note', v_branch_code || 'C');
  v_stock_active :=
    public.is_feature_enabled(p_tenant_id, 'auto_stock_and_alerts')
    OR public.is_feature_enabled(p_tenant_id, 'dynamic_stock_matrix');

  INSERT INTO public.invoices (
    tenant_id, branch_id, invoice_number, invoice_type, parent_invoice_id, customer_id,
    customer_snapshot, tax_mode, supply_type, subtotal, taxable_amount, cgst_amount,
    sgst_amount, igst_amount, round_off, grand_total, paid_amount, due_amount, status,
    idempotency_key, notes, created_by
  ) VALUES (
    p_tenant_id, v_parent.branch_id, v_cn_number, 'return_credit_note', v_parent_id, v_parent.customer_id,
    v_parent.customer_snapshot, v_parent.tax_mode, v_parent.supply_type,
    COALESCE((p_payload->>'subtotal')::numeric, 0),
    COALESCE((p_payload->>'taxable_amount')::numeric, 0),
    COALESCE((p_payload->>'cgst_amount')::numeric, 0),
    COALESCE((p_payload->>'sgst_amount')::numeric, 0),
    COALESCE((p_payload->>'igst_amount')::numeric, 0),
    COALESCE((p_payload->>'round_off')::numeric, 0),
    v_total,
    v_refund,
    0, 'paid', v_idem, NULLIF(p_payload->>'notes', ''), v_actor_id
  )
  RETURNING id INTO v_cn_id;

  -- Returned items (restocked & cost snapshot preserved for zero fake profit/loss)
  FOR v_item IN
    SELECT value FROM jsonb_array_elements(p_payload->'return_items') AS t(value)
    ORDER BY NULLIF(value->>'variant_id', '') ASC NULLS LAST
  LOOP
    v_vid := NULLIF(v_item->>'variant_id', '')::uuid;
    v_qty := (v_item->>'qty')::numeric;
    v_cost_snap := 0;

    IF v_vid IS NOT NULL THEN
      SELECT COALESCE(SUM(qty), 0), COALESCE(MAX(cost_price_snapshot), 0)
      INTO v_sold_qty, v_cost_snap
      FROM public.invoice_items
      WHERE invoice_id = v_parent_id AND variant_id = v_vid AND tenant_id = p_tenant_id;

      IF v_cost_snap = 0 THEN
        SELECT COALESCE(NULLIF(avg_cost, 0), cost_price, 0) INTO v_cost_snap
        FROM public.product_variants
        WHERE id = v_vid AND tenant_id = p_tenant_id;
      END IF;

      SELECT COALESCE(SUM(ii.qty), 0) INTO v_ret_qty
      FROM public.invoice_items ii
      JOIN public.invoices i ON i.id = ii.invoice_id
      WHERE i.parent_invoice_id = v_parent_id AND i.invoice_type = 'return_credit_note'
        AND i.status <> 'cancelled' AND ii.variant_id = v_vid AND ii.tenant_id = p_tenant_id;

      IF v_ret_qty + v_qty > v_sold_qty THEN
        RAISE EXCEPTION 'Return quantity exceeds original sold quantity for variant %', v_vid;
      END IF;

      -- Restock returned item into branch_stock + immutable stock_ledger
      IF v_stock_active THEN
        PERFORM public.apply_stock_delta(
          p_tenant_id, v_parent.branch_id, v_vid, v_qty, 'return', 'credit_note', v_cn_id, v_actor_id, true, NULL, 'Customer return restock'
        );
      END IF;
    END IF;

    INSERT INTO public.invoice_items (
      tenant_id, invoice_id, variant_id, product_name, sku, hsn_code, qty, unit_price,
      cost_price_snapshot, taxable_value, gst_rate, cgst, sgst, igst, line_total
    ) VALUES (
      p_tenant_id, v_cn_id, v_vid, v_item->>'product_name', NULLIF(v_item->>'sku', ''),
      NULLIF(v_item->>'hsn_code', ''), v_qty, (v_item->>'unit_price')::numeric,
      COALESCE(v_cost_snap, 0),
      COALESCE((v_item->>'taxable_value')::numeric, 0), COALESCE((v_item->>'gst_rate')::numeric, 0),
      COALESCE((v_item->>'cgst')::numeric, 0), COALESCE((v_item->>'sgst')::numeric, 0),
      COALESCE((v_item->>'igst')::numeric, 0), COALESCE((v_item->>'line_total')::numeric, 0)
    );
  END LOOP;

  -- Legacy exchange_items path (when caller doesn't create a linked exchange replacement invoice)
  IF (p_payload->'exchange_items') IS NOT NULL AND jsonb_array_length(p_payload->'exchange_items') > 0 THEN
    FOR v_item IN
      SELECT value FROM jsonb_array_elements(p_payload->'exchange_items') AS t(value)
      ORDER BY NULLIF(value->>'variant_id', '') ASC NULLS LAST
    LOOP
      v_vid := NULLIF(v_item->>'variant_id', '')::uuid;
      v_qty := (v_item->>'qty')::numeric;
      IF v_vid IS NOT NULL AND v_stock_active THEN
        PERFORM public.apply_stock_delta(
          p_tenant_id, v_parent.branch_id, v_vid, -v_qty, 'sale', 'size_exchange', v_cn_id, v_actor_id,
          COALESCE((SELECT (t.tax_config->>'allow_negative_stock')::boolean FROM public.tenants t WHERE t.id = p_tenant_id), false),
          NULL, 'Size exchange replacement'
        );
      END IF;
    END LOOP;
  END IF;

  IF v_offset > 0 THEN
    PERFORM set_config('app.allow_invoice_revision', 'true', true);
    UPDATE public.invoices
    SET due_amount = due_amount - v_offset,
        status = CASE
          WHEN due_amount - v_offset <= 0 THEN 'paid'
          WHEN paid_amount + credit_redeemed > 0 THEN 'partial'
          ELSE 'unpaid'
        END
    WHERE id = v_parent_id AND tenant_id = p_tenant_id;
    PERFORM set_config('app.allow_invoice_revision', 'false', true);
    UPDATE public.customers SET current_due = GREATEST(0, current_due - v_offset)
    WHERE id = v_parent.customer_id AND tenant_id = p_tenant_id;
  END IF;

  IF v_parent.customer_id IS NOT NULL AND v_credit_to_balance > 0 THEN
    UPDATE public.customers SET credit_balance = credit_balance + v_credit_to_balance
    WHERE id = v_parent.customer_id AND tenant_id = p_tenant_id;
  END IF;

  RETURN v_cn_id;
END;
$function$;
