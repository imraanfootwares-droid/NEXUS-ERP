"use server";

import { revalidatePath } from "next/cache";
import { canAccess, assertAccess } from "@/lib/auth/access";
import { linkWalkInCustomer } from "@/lib/billing/walk-in-customer";
import { getServerSessionContext } from "@/lib/auth/session";
import { withTenantTx } from "@/lib/db";
import { deleteInvoiceAction, updateFinalizedInvoiceAction } from "@/actions/bill-revisions";
import { billErrorMessage, calculateReplacement } from "@/lib/billing/bill-math";
import { loadInvoiceRenderProps } from "@/lib/billing/invoice-render-props";
import { recordBillRevision } from "@/lib/billing/revisions";
import { moveItemToTrash } from "@/lib/trash/service";
import type { BillTemplateConfig, CustomerRow, InvoiceType, PaymentMode, SupplyType, TaxMode } from "@/types/database";
import type { PoolClient } from "pg";
import { historyLimit } from "@/lib/limits";

export async function createOrFinalizeInvoiceAction(payload: Record<string, unknown>) {
  const ctx = await getServerSessionContext();
  const isEdit = Boolean(payload.draft_id);

  if (isEdit) {
    assertAccess(ctx, "billing.edit", { branchId: String(payload.branch_id || ""), isMutation: true });
  } else if (payload.invoice_type === "estimate_bill_of_supply") {
    assertAccess(ctx, "billing.create_estimate", { branchId: String(payload.branch_id || ""), isMutation: true });
  } else {
    assertAccess(ctx, "billing.create", { branchId: String(payload.branch_id || ""), isMutation: true });
  }

  if ((Number(payload.discount_amount) || 0) > 0) {
    assertAccess(ctx, "billing.apply_discount", { isMutation: true });
  }

  // Money safety validation before committing to DB
  const items = Array.isArray(payload.items) ? (payload.items as Array<Record<string, unknown>>) : [];
  if (items.length === 0) {
    throw new Error("Invoice must contain at least one item.");
  }
  for (const it of items) {
    const qty = Number(it.qty);
    const unitPrice = Number(it.unit_price);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new Error("Each item must have a valid quantity greater than 0.");
    }
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      throw new Error("Each item must have a valid non-negative price.");
    }
  }
  const grandTotal = Number(payload.grand_total);
  const paidAmount = Number(payload.paid_amount ?? 0);
  if (!Number.isFinite(grandTotal) || grandTotal < 0) {
    throw new Error("Invalid invoice total.");
  }
  if (!Number.isFinite(paidAmount) || paidAmount < 0) {
    throw new Error("Invalid paid amount.");
  }

  // Offline bills arrive only through the sync route, which numbers them by device.
  const bill: Record<string, unknown> = { ...payload, offline: null };
  const canSaveCustomer = canAccess(ctx, "customers.manage", { isMutation: true }).allowed;
  const invoiceId = await withTenantTx(
    { tenantId: ctx.tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
    async (client) => {
      const linked = canSaveCustomer ? await linkWalkInCustomer(client, ctx.tenant.id, bill) : bill;
      const res = await client.query<{ id: string }>(
        "SELECT public.create_invoice_atomic($1, $2::jsonb) AS id",
        [ctx.tenant.id, JSON.stringify({ ...linked, created_by: ctx.user.id })]
      );
      return res.rows[0].id;
    }
  );

  revalidatePath("/dashboard/billing");
  revalidatePath("/dashboard/billing/new");
  revalidatePath("/dashboard/customers");
  revalidatePath("/dashboard/stock");
  revalidatePath("/dashboard");
  return invoiceId;
}

/**
 * Production builds hide the text of anything a server action throws, so the
 * screens call these wrappers and get the reason back as a normal answer.
 */
type BillResult<T = unknown> = ({ ok: true } & T) | { ok: false; error: string };

async function answer<T extends object>(
  work: () => Promise<T>,
  items: Array<Record<string, unknown>> = []
): Promise<BillResult<T>> {
  try {
    return { ok: true, ...(await work()) };
  } catch (err) {
    // Redirects and not-found are Next.js control flow, not billing errors.
    if (String((err as { digest?: unknown })?.digest ?? "").startsWith("NEXT_")) throw err;
    console.error("[billing]", err);
    return { ok: false, error: billErrorMessage(err, items) };
  }
}

export async function saveBillAction(payload: Record<string, unknown>, editInvoiceId?: string | null) {
  const items = Array.isArray(payload.items) ? (payload.items as Array<Record<string, unknown>>) : [];
  return answer(
    async () => ({
      id: editInvoiceId
        ? await updateFinalizedInvoiceAction(editInvoiceId, payload)
        : await createOrFinalizeInvoiceAction(payload),
    }),
    items
  );
}

export async function cancelBillAction(invoiceId: string, reason: string) {
  return answer(async () => {
    await cancelInvoiceAction(invoiceId, reason);
    return {};
  });
}

export async function deleteBillAction(invoiceId: string) {
  return answer(async () => {
    await deleteInvoiceAction(invoiceId);
    return {};
  });
}

export async function returnBillAction(payload: Record<string, unknown>) {
  return answer(() => processReturnOrExchangeAction(payload));
}

export async function receiveBillPaymentAction(payload: {
  customerId: string | null;
  invoiceId: string;
  amount: number;
  mode: PaymentMode;
}) {
  return answer(async () => {
    await collectCustomerDueAction(payload);
    return {};
  });
}

export async function cancelInvoiceAction(invoiceId: string, reason: string) {
  const ctx = await getServerSessionContext();
  assertAccess(ctx, "billing.cancel", { isMutation: true });

  const cleanReason = reason.trim() || "Cancelled by admin";
  await withTenantTx(
    { tenantId: ctx.tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
    async (client) => {
      const preRes = await client.query(
        "SELECT id, invoice_number, status, grand_total, customer_snapshot FROM public.invoices WHERE id = $1 AND tenant_id = $2",
        [invoiceId, ctx.tenant.id]
      );
      const pre = preRes.rows[0];

      await client.query("SELECT public.cancel_invoice_atomic($1, $2, $3, $4)", [
        ctx.tenant.id,
        invoiceId,
        ctx.user.id,
        cleanReason,
      ]);

      if (pre) {
        await recordBillRevision(client, {
          tenantId: ctx.tenant.id,
          entityType: "invoice",
          entityId: invoiceId,
          entityLabel: pre.invoice_number || "DRAFT",
          action: "cancelled",
          summary: `Cancelled bill ${pre.invoice_number || "DRAFT"} — ${cleanReason}`,
          changes: [{ field: "Status", before: String(pre.status || "active"), after: "cancelled" }],
          beforeSnapshot: { status: pre.status, grand_total: Number(pre.grand_total || 0), customer_snapshot: pre.customer_snapshot },
          afterSnapshot: { status: "cancelled", reason: cleanReason },
          actorId: ctx.user.id,
          actorName: ctx.user.full_name,
        });
      }
    }
  );

  revalidatePath("/dashboard/billing");
  revalidatePath("/dashboard/customers", "layout");
  revalidatePath("/dashboard/stock");
  revalidatePath("/dashboard");
}

export async function deleteDraftInvoiceAction(invoiceId: string) {
  const ctx = await getServerSessionContext();
  assertAccess(ctx, "billing.edit", { isMutation: true });

  await withTenantTx(
    { tenantId: ctx.tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
    async (client) => {
      await client.query(
        "DELETE FROM public.invoices WHERE id = $1 AND tenant_id = $2 AND status = 'draft'",
        [invoiceId, ctx.tenant.id]
      );
    }
  );
  revalidatePath("/dashboard/billing");
}

export async function deleteBillTemplateAction(templateId: string) {
  const ctx = await getServerSessionContext();
  assertAccess(ctx, "bill_designer.manage", { isMutation: true });

  await withTenantTx(
    { tenantId: ctx.tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
    async (client) => {
      await client.query(
        "DELETE FROM public.bill_templates WHERE id = $1 AND tenant_id = $2 AND is_default = false",
        [templateId, ctx.tenant.id]
      );
    }
  );
  revalidatePath("/dashboard/bill-designer");
}

export async function updateExpenseAction(input: {
  id: string;
  category: string;
  amount: number;
  mode: PaymentMode;
  note?: string;
}) {
  const ctx = await getServerSessionContext();
  assertAccess(ctx, "analytics.view_sales", { isMutation: true });

  await withTenantTx(
    { tenantId: ctx.tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
    async (client) => {
      await client.query(
        `UPDATE public.expenses SET category = $1, amount = $2, mode = $3, note = $4
         WHERE id = $5 AND tenant_id = $6`,
        [input.category.trim(), input.amount, input.mode, input.note?.trim() || null, input.id, ctx.tenant.id]
      );
    }
  );
  revalidatePath("/dashboard/reports");
}

export async function deleteExpenseAction(expenseId: string) {
  const ctx = await getServerSessionContext();
  assertAccess(ctx, "analytics.view_sales", { isMutation: true });

  await withTenantTx(
    { tenantId: ctx.tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
    async (client) => {
      if (ctx.enabledFeatures.trash_bin) {
        const expRes = await client.query<{
          id: string;
          branch_id: string;
          category: string;
          amount: string;
          mode: string;
          expense_date: string;
          note: string | null;
          created_by: string | null;
        }>(
          `SELECT id, branch_id, category, amount::text, mode, expense_date::text, note, created_by
           FROM public.expenses WHERE id = $1 AND tenant_id = $2`,
          [expenseId, ctx.tenant.id]
        );
        const exp = expRes.rows[0];
        if (exp) {
          await moveItemToTrash(client, {
            tenantId: ctx.tenant.id,
            entityType: "expense",
            entityId: exp.id,
            title: `Expense: ${exp.category}`,
            subtitle: `${exp.expense_date} · ${exp.mode.toUpperCase()}${exp.note ? ` · ${exp.note}` : ""}`,
            amount: Number(exp.amount || 0),
            snapshot: { ...exp, amount: Number(exp.amount || 0) },
            deletedBy: ctx.user.id,
            deletedByName: ctx.user.full_name,
          });
        }
      }
      await client.query("DELETE FROM public.expenses WHERE id = $1 AND tenant_id = $2", [
        expenseId,
        ctx.tenant.id,
      ]);
    }
  );
  revalidatePath("/dashboard/reports");
  revalidatePath("/dashboard/trash");
}

export async function processReturnOrExchangeAction(payload: Record<string, unknown>) {
  const ctx = await getServerSessionContext();
  assertAccess(ctx, "billing.process_return", { isMutation: true });

  const result = await withTenantTx(
    { tenantId: ctx.tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
    async (client) => {
      const exchangeRep = payload.exchange_replacement as
        | {
            variant_id: string;
            qty: number;
            payment_mode?: PaymentMode;
            settlement_mode?: "refund" | "credit_balance";
          }
        | undefined
        | null;

      // Clean exchange flow:
      // 1) Issue Return Credit Note (restocks returned item & reverses its revenue + COGS -> zero fake profit/loss)
      // 2) Atomically create a linked Replacement Sale Invoice (deducts replacement stock & records exact extra pay or refund)
      if (exchangeRep && exchangeRep.variant_id && Number(exchangeRep.qty) > 0) {
        const parentId = String(payload.parent_invoice_id || "");
        const parentRes = await client.query<{
          id: string;
          invoice_number: string;
          invoice_type: InvoiceType;
          branch_id: string;
          customer_id: string | null;
          customer_snapshot: Record<string, unknown> | null;
          tax_mode: TaxMode;
          supply_type: SupplyType;
          customer_type: string | null;
        }>(
          `SELECT i.id, i.invoice_number, i.invoice_type, i.branch_id, i.customer_id, i.customer_snapshot,
                  i.tax_mode, i.supply_type, c.customer_type
           FROM public.invoices i
           LEFT JOIN public.customers c ON c.id = i.customer_id
           WHERE i.id = $1 AND i.tenant_id = $2`,
          [parentId, ctx.tenant.id]
        );
        const parent = parentRes.rows[0];
        if (!parent) throw new Error("Original invoice not found.");

        const [repVar] = await loadReplacementOptions(client, ctx.tenant.id, exchangeRep.variant_id);
        if (!repVar) throw new Error("Selected replacement variant not found.");

        const exQty = Math.max(1, Number(exchangeRep.qty));
        const replacement = calculateReplacement({
          invoiceType: parent.invoice_type,
          taxMode: parent.tax_mode,
          supplyType: parent.supply_type,
          qty: exQty,
          variant: repVar,
          wholesaleCustomer: parent.customer_type === "wholesale",
        });
        const exRounded = replacement.grand_total;

        const returnTotal = Number(payload.grand_total || 0);
        const netDiff = Number((exRounded - returnTotal).toFixed(2));
        const payMode: PaymentMode = exchangeRep.payment_mode || "cash";
        const refundToCredit =
          netDiff < 0 && exchangeRep.settlement_mode === "credit_balance" && Boolean(parent.customer_id);
        const refundCash = netDiff < 0 && !refundToCredit ? Math.abs(netDiff) : 0;
        const creditBal = netDiff < 0 && refundToCredit ? Math.abs(netDiff) : 0;

        const settlementLabel =
          netDiff > 0
            ? `Customer paid extra ₹${netDiff.toLocaleString("en-IN")} (${payMode.toUpperCase()})`
            : netDiff < 0
            ? refundToCredit
              ? `Credited ₹${Math.abs(netDiff).toLocaleString("en-IN")} to customer balance`
              : `Shop refunded ₹${Math.abs(netDiff).toLocaleString("en-IN")} (${payMode.toUpperCase()})`
            : "Even exchange (₹0 difference)";

        // 1. Issue Credit Note (restocks returned item only; replacement deducted by replacement invoice below)
        const cnPayload = {
          ...payload,
          is_exchange: true,
          exchange_items: [],
          refund_paid: refundCash,
          refund_mode: payload.refund_mode ?? "cash",
          credit_to_balance: creditBal,
          notes: `${String(payload.notes || "Exchange")} • ${settlementLabel}`,
          created_by: ctx.user.id,
        };
        const cnRes = await client.query<{ id: string }>(
          "SELECT public.process_return_atomic($1, $2::jsonb) AS id",
          [ctx.tenant.id, JSON.stringify(cnPayload)]
        );
        const cnId = cnRes.rows[0].id;

        // 2. Issue linked Replacement Sale Invoice (deducts replacement item stock & captures exact revenue/COGS)
        const repInvoicePayload = {
          branch_id: parent.branch_id,
          invoice_type: parent.invoice_type === "estimate_bill_of_supply" ? "estimate_bill_of_supply" : "sale",
          status: "paid",
          customer_id: parent.customer_id,
          customer_snapshot: parent.customer_snapshot ?? { name: "Walk-In Customer" },
          tax_mode: parent.invoice_type === "estimate_bill_of_supply" ? "none" : parent.tax_mode,
          supply_type: parent.supply_type,
          subtotal: replacement.subtotal,
          discount_amount: 0,
          taxable_amount: replacement.taxable_amount,
          cgst_amount: replacement.cgst_amount,
          sgst_amount: replacement.sgst_amount,
          igst_amount: replacement.igst_amount,
          round_off: replacement.round_off,
          grand_total: exRounded,
          paid_amount: exRounded,
          due_amount: 0,
          notes: `Exchange replacement for ${parent.invoice_number || "bill"} • Return credit ₹${returnTotal.toLocaleString("en-IN")} • ${settlementLabel}`,
          items: replacement.items.map((item) => ({
            ...item,
            variant_attributes: repVar.attributes ?? {},
          })),
          payments: netDiff > 0 ? [{ mode: payMode, amount: netDiff, reference_no: `EXCH-${parent.invoice_number || ""}` }] : [],
          created_by: ctx.user.id,
        };

        // An exchange must work even when the year's bills are used up.
        await client.query("SELECT set_config('app.exchange_bill', 'true', true)");
        const exInvRes = await client.query<{ id: string }>(
          "SELECT public.create_invoice_atomic($1, $2::jsonb) AS id",
          [ctx.tenant.id, JSON.stringify(repInvoicePayload)]
        );
        const exchangeInvoiceId = exInvRes.rows[0].id;
        await client.query("SELECT set_config('app.exchange_bill', 'false', true)");

        return { creditNoteId: cnId, exchangeInvoiceId, netDifference: netDiff, settlementLabel };
      }

      // Pure return (no exchange)
      const dueOnBill = async () => {
        const row = await client.query<{ due_amount: string }>(
          "SELECT due_amount::text FROM public.invoices WHERE id = $1 AND tenant_id = $2",
          [String(payload.parent_invoice_id || ""), ctx.tenant.id]
        );
        return Number(row.rows[0]?.due_amount ?? 0);
      };
      const dueBefore = await dueOnBill();
      const res = await client.query<{ id: string }>(
        "SELECT public.process_return_atomic($1, $2::jsonb) AS id",
        [ctx.tenant.id, JSON.stringify({ ...payload, is_exchange: false, created_by: ctx.user.id })]
      );
      const setOff = Number((dueBefore - (await dueOnBill())).toFixed(2));
      return {
        creditNoteId: res.rows[0].id,
        exchangeInvoiceId: null,
        netDifference: -Number(payload.grand_total || 0),
        settlementLabel:
          setOff > 0
            ? `Credit note issued. ₹${setOff.toLocaleString("en-IN")} taken off what the customer owes.`
            : "Credit note issued & stock restocked",
      };
    }
  );

  revalidatePath("/dashboard/billing");
  revalidatePath("/dashboard/stock");
  revalidatePath("/dashboard/valuation");
  revalidatePath("/dashboard/customers");
  revalidatePath("/dashboard");
  return result;
}

/** Products that can replace a returned one, with everything needed to price them. */
async function loadReplacementOptions(client: PoolClient, tenantId: string, variantId?: string) {
  const res = await client.query<{
    variant_id: string;
    sku: string;
    product_name: string;
    hsn_code: string | null;
    attributes: Record<string, string> | null;
    selling_price: string;
    wholesale_price: string;
    gst_rate: string;
    rate_rule_type: "flat" | "price_threshold" | null;
    threshold_amount: string | null;
    rate_below_threshold: string | null;
    rate_above_threshold: string | null;
    default_gst_rate: string | null;
  }>(
    `SELECT pv.id AS variant_id, pv.sku, p.name AS product_name, p.hsn_code, pv.attributes,
            pv.selling_price::text, pv.wholesale_price::text, p.gst_rate::text,
            h.rate_rule_type, h.threshold_amount::text, h.rate_below_threshold::text,
            h.rate_above_threshold::text, h.default_gst_rate::text
     FROM public.product_variants pv
     JOIN public.products p ON p.id = pv.product_id
     LEFT JOIN LATERAL (
       SELECT * FROM public.hsn_codes
       WHERE code = p.hsn_code AND (tenant_id = $1 OR tenant_id IS NULL)
       ORDER BY tenant_id NULLS LAST LIMIT 1
     ) h ON true
     WHERE pv.tenant_id = $1 AND pv.is_active = true AND ($2::uuid IS NULL OR pv.id = $2::uuid)
     ORDER BY p.name, pv.sku
     LIMIT ${historyLimit(200, 100000)}`,
    [tenantId, variantId ?? null]
  );
  return res.rows.map((r) => ({
    variant_id: r.variant_id,
    id: r.variant_id,
    sku: r.sku,
    product_name: r.product_name,
    hsn_code: r.hsn_code,
    attributes: r.attributes ?? {},
    selling_price: Number(r.selling_price || 0),
    wholesale_price: Number(r.wholesale_price || 0),
    gst_rate: Number(r.gst_rate || 0),
    hsn_rule: r.rate_rule_type
      ? {
          rate_rule_type: r.rate_rule_type,
          threshold_amount: r.threshold_amount === null ? null : Number(r.threshold_amount),
          rate_below_threshold: r.rate_below_threshold === null ? null : Number(r.rate_below_threshold),
          rate_above_threshold: r.rate_above_threshold === null ? null : Number(r.rate_above_threshold),
          default_gst_rate: Number(r.default_gst_rate ?? 0),
        }
      : null,
  }));
}

export async function getInvoiceItemsForReturnAction(invoiceId: string) {
  const ctx = await getServerSessionContext();
  assertAccess(ctx, "billing.process_return");

  return withTenantTx(
    { tenantId: ctx.tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
    async (client) => {
      const [invRes, itemsRes, returnedRes, exchangeOptions] = await Promise.all([
        client.query<{
          id: string;
          invoice_number: string;
          invoice_type: InvoiceType;
          customer_id: string | null;
          customer_type: string | null;
          tax_mode: TaxMode;
          supply_type: SupplyType;
          branch_id: string;
          due_amount: string;
          grand_total: string;
          returned_total: string;
        }>(
          `SELECT i.id, i.invoice_number, i.invoice_type, i.customer_id, c.customer_type, i.tax_mode,
                  i.supply_type, i.branch_id, i.due_amount::text, i.grand_total::text,
                  (SELECT COALESCE(SUM(r.grand_total), 0) FROM public.invoices r
                    WHERE r.parent_invoice_id = i.id AND r.tenant_id = i.tenant_id
                      AND r.invoice_type = 'return_credit_note' AND r.status <> 'cancelled')::text AS returned_total
           FROM public.invoices i
           LEFT JOIN public.customers c ON c.id = i.customer_id
           WHERE i.id = $1 AND i.tenant_id = $2`,
          [invoiceId, ctx.tenant.id]
        ),
        client.query<{
          id: string;
          variant_id: string | null;
          product_name: string;
          sku: string | null;
          hsn_code: string | null;
          qty: string;
          unit_price: string;
          taxable_value: string;
          gst_rate: string;
          cgst: string;
          sgst: string;
          igst: string;
          line_total: string;
        }>(
          "SELECT id, variant_id, product_name, sku, hsn_code, qty::text, unit_price::text, taxable_value::text, gst_rate::text, cgst::text, sgst::text, igst::text, line_total::text FROM public.invoice_items WHERE invoice_id = $1 AND tenant_id = $2 ORDER BY line_no NULLS LAST, id",
          [invoiceId, ctx.tenant.id]
        ),
        client.query<{ variant_id: string | null; product_name: string; ret_qty: string }>(
          `SELECT ii.variant_id, ii.product_name, COALESCE(SUM(ii.qty), 0)::text AS ret_qty
           FROM public.invoice_items ii
           JOIN public.invoices i ON i.id = ii.invoice_id
           WHERE i.parent_invoice_id = $1 AND i.invoice_type = 'return_credit_note'
             AND i.status <> 'cancelled' AND i.tenant_id = $2
           GROUP BY ii.variant_id, ii.product_name`,
          [invoiceId, ctx.tenant.id]
        ),
        loadReplacementOptions(client, ctx.tenant.id),
      ]);
      // Typed-in items have no product, so what was already returned is matched by name.
      const keyOf = (variantId: string | null, name: string) => variantId ?? `name:${name}`;
      const returned = new Map<string, number>();
      for (const r of returnedRes.rows) {
        const key = keyOf(r.variant_id, r.product_name);
        returned.set(key, (returned.get(key) ?? 0) + Number(r.ret_qty || 0));
      }
      return {
        invoice: invRes.rows[0] ?? null,
        items: itemsRes.rows.map((it) => {
          // When one product sits on two lines, earlier returns are used up line by line.
          const key = keyOf(it.variant_id, it.product_name);
          const used = Math.min(Number(it.qty), returned.get(key) ?? 0);
          returned.set(key, (returned.get(key) ?? 0) - used);
          return { ...it, already_returned: used };
        }),
        exchangeOptions,
      };
    }
  );
}

export async function collectCustomerDueAction(payload: {
  customerId: string | null;
  invoiceId?: string | null;
  amount: number;
  mode: PaymentMode;
  referenceNo?: string;
}) {
  const ctx = await getServerSessionContext();
  assertAccess(ctx, "customers.manage", { isMutation: true });

  await withTenantTx(
    { tenantId: ctx.tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
    async (client) => {
      await client.query("SELECT public.collect_customer_due_atomic($1, $2::jsonb)", [
        ctx.tenant.id,
        JSON.stringify({
          customer_id: payload.customerId,
          invoice_id: payload.invoiceId ?? null,
          amount: payload.amount,
          mode: payload.mode,
          reference_no: payload.referenceNo ?? null,
          recorded_by: ctx.user.id,
        }),
      ]);
    }
  );

  revalidatePath("/dashboard/customers");
  revalidatePath("/dashboard/billing");
}

export async function saveBillTemplateAction(input: {
  id?: string;
  name: string;
  format: "a4" | "a5" | "thermal_80mm" | "thermal_58mm";
  isDefault: boolean;
  config: BillTemplateConfig;
}) {
  const ctx = await getServerSessionContext();
  assertAccess(ctx, "bill_designer.manage", { isMutation: true });

  await withTenantTx(
    { tenantId: ctx.tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
    async (client) => {
      if (input.isDefault) {
        const category = input.config.bill_category;
        if (category === "gst" || category === "normal") {
          await client.query(
            `UPDATE public.bill_templates
             SET is_default = false
             WHERE tenant_id = $1
               AND COALESCE(config->>'bill_category', CASE WHEN (config->>'show_gst_summary')::boolean IS FALSE THEN 'normal' ELSE 'gst' END) = $2`,
            [ctx.tenant.id, category]
          );
        } else {
          await client.query("UPDATE public.bill_templates SET is_default = false WHERE tenant_id = $1", [
            ctx.tenant.id,
          ]);
        }
      }
      if (input.id) {
        await client.query(
          "UPDATE public.bill_templates SET name = $1, format = $2, is_default = $3, config = $4 WHERE id = $5 AND tenant_id = $6",
          [input.name, input.format, input.isDefault, JSON.stringify(input.config), input.id, ctx.tenant.id]
        );
      } else {
        await client.query(
          "INSERT INTO public.bill_templates (tenant_id, name, format, is_default, config) VALUES ($1, $2, $3, $4, $5)",
          [ctx.tenant.id, input.name, input.format, input.isDefault, JSON.stringify(input.config)]
        );
      }
    }
  );
  revalidatePath("/dashboard/bill-designer");
  revalidatePath("/dashboard/billing");
  revalidatePath("/dashboard/billing/new");
}

export async function savePosScreenLayoutAction(posUi: {
  layout: "grid" | "list";
  show_thumbs: boolean;
  show_hsn_col: boolean;
  quick_pay_modes: PaymentMode[];
}) {
  const ctx = await getServerSessionContext();
  assertAccess(ctx, "bill_designer.manage", { isMutation: true });

  await withTenantTx(
    { tenantId: ctx.tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
    async (client) => {
      const nextBrand = { ...(ctx.tenant.brand_config ?? {}), pos_ui: posUi };
      await client.query("UPDATE public.tenants SET brand_config = $1 WHERE id = $2", [
        JSON.stringify(nextBrand),
        ctx.tenant.id,
      ]);
    }
  );
  revalidatePath("/dashboard/bill-designer");
  revalidatePath("/dashboard/billing/new");
}

export async function recordExpenseAction(input: {
  branchId: string;
  category: string;
  amount: number;
  mode: PaymentMode;
  expenseDate: string;
  note?: string;
}) {
  const ctx = await getServerSessionContext();
  assertAccess(ctx, "analytics.view_sales", { branchId: input.branchId, isMutation: true });

  await withTenantTx(
    { tenantId: ctx.tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
    async (client) => {
      await client.query(
        `INSERT INTO public.expenses (tenant_id, branch_id, category, amount, mode, expense_date, note, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [ctx.tenant.id, input.branchId, input.category, input.amount, input.mode, input.expenseDate, input.note ?? null, ctx.user.id]
      );
    }
  );
  revalidatePath("/dashboard/reports");
  revalidatePath("/dashboard");
}

export async function closeDayCashAction(input: {
  branchId: string;
  closeDate: string;
  countedCash: number;
  note?: string;
}) {
  const ctx = await getServerSessionContext();
  assertAccess(ctx, "billing.cancel", { branchId: input.branchId, isMutation: true });

  await withTenantTx(
    { tenantId: ctx.tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
    async (client) => {
      const payRes = await client.query<{ mode: string; total: string }>(
        `SELECT ip.mode, COALESCE(SUM(ip.amount), 0)::text AS total
         FROM public.invoice_payments ip
         JOIN public.invoices i ON i.id = ip.invoice_id
         WHERE ip.tenant_id = $1 AND i.branch_id = $2 AND i.status <> 'cancelled'
           AND (ip.paid_at AT TIME ZONE 'Asia/Kolkata')::date = $3::date
         GROUP BY ip.mode`,
        [ctx.tenant.id, input.branchId, input.closeDate]
      );

      const expRes = await client.query<{ total: string }>(
        `SELECT COALESCE(SUM(amount), 0)::text AS total FROM public.expenses
         WHERE tenant_id = $1 AND branch_id = $2 AND mode = 'cash' AND expense_date = $3::date`,
        [ctx.tenant.id, input.branchId, input.closeDate]
      );

      // Refunds handed back for returns, and money received or paid on account.
      const moveRes = await client.query<{ refunds: string; received: string; paid_out: string }>(
        `SELECT
           (SELECT COALESCE(SUM(paid_amount), 0) FROM public.invoices
             WHERE tenant_id = $1 AND branch_id = $2 AND invoice_type = 'return_credit_note'
               AND status <> 'cancelled' AND COALESCE(refund_mode, 'cash') = 'cash'
               AND (created_at AT TIME ZONE 'Asia/Kolkata')::date = $3::date)::text AS refunds,
           (SELECT COALESCE(SUM(credit), 0) FROM public.party_ledger_entries
             WHERE tenant_id = $1 AND branch_id = $2 AND party_type = 'customer' AND pay_mode = 'cash'
               AND (entry_date AT TIME ZONE 'Asia/Kolkata')::date = $3::date)::text AS received,
           (SELECT COALESCE(SUM(credit), 0) FROM public.party_ledger_entries
             WHERE tenant_id = $1 AND branch_id = $2 AND party_type = 'supplier' AND pay_mode = 'cash'
               AND (entry_date AT TIME ZONE 'Asia/Kolkata')::date = $3::date)::text AS paid_out`,
        [ctx.tenant.id, input.branchId, input.closeDate]
      );

      const map = Object.fromEntries(payRes.rows.map((r) => [r.mode, Number(r.total)]));
      const cashIn = (map.cash ?? 0) + Number(moveRes.rows[0]?.received ?? 0);
      const expCash = Number(expRes.rows[0]?.total ?? 0);
      const cashOut = expCash + Number(moveRes.rows[0]?.refunds ?? 0) + Number(moveRes.rows[0]?.paid_out ?? 0);
      const expectedCash = Number((cashIn - cashOut).toFixed(2));
      const variance = Number((input.countedCash - expectedCash).toFixed(2));

      await client.query(
        `INSERT INTO public.day_closes
         (tenant_id, branch_id, close_date, expected_cash, counted_cash, variance_cash, upi_total, card_total, bank_total, expense_cash, note, closed_by)
         VALUES ($1, $2, $3::date, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          ctx.tenant.id,
          input.branchId,
          input.closeDate,
          expectedCash,
          input.countedCash,
          variance,
          map.upi ?? 0,
          map.card ?? 0,
          map.bank_transfer ?? 0,
          expCash,
          input.note ?? null,
          ctx.user.id,
        ]
      );
    }
  );
  revalidatePath("/dashboard/reports");
}

/** Data for the bill Preview popup on the Billing & Ledger page (same design as Print). */
export async function getInvoicePreviewAction(invoiceId: string) {
  // Reasons are returned, not thrown: the app hides thrown errors from the screen.
  try {
    const ctx = await getServerSessionContext();
    if (!ctx) return { ok: false as const, error: "Your sign-in has ended. Reload the page and sign in again." };
    assertAccess(ctx, "billing.view");
    const tenant = ctx.tenant;
    const props = await withTenantTx(
      { tenantId: tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
      (client) => loadInvoiceRenderProps(client, tenant, invoiceId)
    );
    if (!props) return { ok: false as const, error: "This bill was not found. It may have been deleted." };
    return { ok: true as const, ...props };
  } catch (err) {
    const reason = err instanceof Error ? err.message : "";
    console.error("Bill preview failed:", err);
    return {
      ok: false as const,
      error: reason.startsWith("ACCESS_DENIED")
        ? "You do not have permission to view this bill."
        : "The bill could not be loaded from the database. Please press Try again.",
    };
  }
}

/** Fast server-side customer search for the Right Customer Sidebar (scales to 1,000+ customers). */
export async function searchCustomersForBillingAction(
  queryText: string,
  filterType?: "all" | "wholesale" | "retail" | "due"
): Promise<{ customers: CustomerRow[]; total: number }> {
  const ctx = await getServerSessionContext();
  assertAccess(ctx, "billing.create");
  const tenant = ctx.tenant;
  const q = queryText.trim();

  return withTenantTx(
    { tenantId: tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
    async (client) => {
      const params: unknown[] = [tenant.id];
      const where: string[] = ["tenant_id = $1", "is_active = true"];

      if (q.length > 0) {
        params.push(`%${q}%`);
        const idx = params.length;
        where.push(`(name ILIKE $${idx} OR COALESCE(phone, '') ILIKE $${idx} OR COALESCE(gstin, '') ILIKE $${idx})`);
      }
      if (filterType === "wholesale" || filterType === "retail") {
        params.push(filterType);
        where.push(`customer_type = $${params.length}`);
      } else if (filterType === "due") {
        where.push("current_due > 0");
      }

      const whereSql = where.join(" AND ");
      const countRes = await client.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM public.customers WHERE ${whereSql}`,
        params
      );
      const rowsRes = await client.query<CustomerRow>(
        `SELECT id, tenant_id, name, phone, email, gstin, state_code, address, customer_type,
                default_discount_pct, credit_limit, credit_days, current_due, credit_balance, is_active, updated_at
         FROM public.customers WHERE ${whereSql} ORDER BY name ASC LIMIT 60`,
        params
      );
      return {
        customers: rowsRes.rows,
        total: Number(countRes.rows[0]?.cnt ?? 0),
      };
    }
  );
}
