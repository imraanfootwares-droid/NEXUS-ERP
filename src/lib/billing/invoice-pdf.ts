import type { PoolClient } from "pg";
import { ITEMS_WITH_UNIT_SQL } from "@/lib/billing/invoice-render-props";
import { resolveSellerProfile, selectTemplateForBill } from "@/lib/billing/seller-profile";
import { stateLabel } from "@/lib/gst/summary";
import { INDIAN_STATES } from "@/lib/constants/saas";
import { renderInvoicePdfBuffer } from "@/lib/pdf/documents";
import { fetchImageForPdf } from "@/lib/pdf/image-helper";
import { resolveEffectiveLogoUrl } from "@/lib/storage/logo-data-url";
import { getPublicAssetUrl } from "@/lib/storage/s3-client";
import type { BillTemplateRow, TenantRow } from "@/types/database";

/** Reads one bill. Call inside a tenant transaction, then render outside it. */
export async function loadInvoiceForPdf(client: PoolClient, tenant: TenantRow, invoiceId: string) {
  const [invRes, itemsRes, tplRes] = await Promise.all([
    client.query(
      `SELECT i.*, b.name AS branch_name, b.address AS branch_address, b.phone AS branch_phone, b.gstin AS branch_gstin,
              b.state_code AS branch_state, o.invoice_number AS against_number, o.created_at AS against_date,
              p.full_name AS creator_name, COALESCE(p.username, p.email) AS creator_login
       FROM public.invoices i
       JOIN public.branches b ON b.id = i.branch_id
       LEFT JOIN public.profiles p ON p.id = i.created_by
       LEFT JOIN public.invoices o ON o.id = i.parent_invoice_id AND o.tenant_id = i.tenant_id
       WHERE i.id = $1 AND i.tenant_id = $2`,
      [invoiceId, tenant.id]
    ),
    client.query(ITEMS_WITH_UNIT_SQL, [invoiceId, tenant.id]),
    client.query<BillTemplateRow>(
      "SELECT * FROM public.bill_templates WHERE tenant_id = $1 ORDER BY is_default DESC, created_at ASC",
      [tenant.id]
    ),
  ]);
  if (invRes.rows.length === 0) return null;
  return { inv: invRes.rows[0], items: itemsRes.rows, templates: tplRes.rows };
}

export type InvoicePdfSource = NonNullable<Awaited<ReturnType<typeof loadInvoiceForPdf>>>;

export async function renderInvoicePdf(
  tenant: TenantRow,
  data: InvoicePdfSource
): Promise<{ pdf: Buffer; filename: string }> {
  const { inv, items, templates } = data;
  const isGstBill =
    inv.invoice_type !== "estimate_bill_of_supply" &&
    (Number(inv.cgst_amount) > 0 ||
      Number(inv.sgst_amount) > 0 ||
      Number(inv.igst_amount) > 0 ||
      items.some((it) => Number(it.gst_rate || 0) > 0));
  const tpl = selectTemplateForBill(templates, isGstBill)?.config ?? null;
  const seller = resolveSellerProfile(tenant, {
    name: inv.branch_name,
    address: inv.branch_address,
    phone: inv.branch_phone,
    gstin: inv.branch_gstin,
  });
  const showLogo = tpl?.show_logo ?? true;
  const rawLogoKey = tenant.brand_config?.logo_key ?? null;
  const profileDefaultLogo =
    tenant.brand_config?.logo_pdf_data_url ||
    (rawLogoKey ? getPublicAssetUrl(rawLogoKey) : null);
  const logoSource = resolveEffectiveLogoUrl({
    perBillOverride: (inv.customer_snapshot as { custom_logo_data_url?: string | null } | null)?.custom_logo_data_url ?? null,
    templateOverride: tpl?.custom_logo_data_url ?? null,
    profileDefault: profileDefaultLogo,
  });
  const pdfSafeLogo = showLogo && logoSource ? await fetchImageForPdf(logoSource, { format: "png", maxDim: 160 }) : null;
  const builtBy = inv.creator_name
    ? `${inv.creator_name}${inv.creator_login ? ` (${inv.creator_login.includes("@") ? "" : "@"}${inv.creator_login})` : ""}`
    : null;

  const pdf = await renderInvoicePdfBuffer({
    tenantName: seller.businessName,
    logoUrl: showLogo ? pdfSafeLogo : null,
    accentColor: tpl?.accent_color || tenant.brand_config?.primary_color || null,
    branchName: inv.branch_name,
    branchAddress: seller.address,
    branchPhone: seller.phone,
    branchEmail: seller.email,
    branchGstin: seller.gstin,
    signatoryName: seller.signatoryName,
    bankDetails: (tpl?.show_bank_details ?? true) && seller.hasBankDetails ? seller.bankDetails : null,
    invoiceNumber: inv.invoice_number || "DRAFT",
    invoiceType: inv.invoice_type,
    createdAt: inv.created_at,
    builtBy,
    customerName: inv.customer_snapshot?.name || "Walk-In Customer",
    customerPhone: inv.customer_snapshot?.phone,
    customerGstin: inv.customer_snapshot?.gstin,
    customerAddress: inv.customer_snapshot?.address || null,
    shipToName: inv.customer_snapshot?.ship_to_name || null,
    shipToAddress: inv.customer_snapshot?.ship_to_address || null,
    placeOfSupply: inv.customer_snapshot?.state_code
      ? INDIAN_STATES[inv.customer_snapshot.state_code]
        ? `${INDIAN_STATES[inv.customer_snapshot.state_code]} (${inv.customer_snapshot.state_code})`
        : inv.customer_snapshot.state_code
      : null,
    supplyType: inv.supply_type,
    supplierState: stateLabel(seller.gstin || inv.branch_state, INDIAN_STATES),
    againstInvoice: inv.against_number
      ? `${inv.against_number} dated ${new Date(inv.against_date).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" })}`
      : null,
    subtotal: Number(inv.subtotal),
    discountAmount: Number(inv.discount_amount),
    taxableAmount: Number(inv.taxable_amount),
    cgstAmount: Number(inv.cgst_amount),
    sgstAmount: Number(inv.sgst_amount),
    igstAmount: Number(inv.igst_amount),
    roundOff: Number(inv.round_off),
    grandTotal: Number(inv.grand_total),
    paidAmount: Number(inv.paid_amount),
    dueAmount: Number(inv.due_amount),
    creditRedeemed: Number(inv.credit_redeemed ?? 0),
    status: inv.status,
    terms: tpl?.terms || undefined,
    footerNote: tpl?.footer_note || "THANKS FOR YOUR BUSINESS",
    showHsn: tpl?.show_hsn ?? isGstBill,
    showGst: isGstBill ? tpl?.show_gst_summary ?? true : false,
    items: items.map((it) => ({
      product_name: it.product_name,
      sku: it.sku,
      hsn_code: it.hsn_code,
      qty: Number(it.qty),
      unit_price: Number(it.unit_price),
      gst_rate: Number(it.gst_rate),
      taxable_value: Number(it.taxable_value),
      cgst: Number(it.cgst),
      sgst: Number(it.sgst),
      igst: Number(it.igst),
      unit: it.unit,
      line_total: Number(it.line_total),
    })),
  });

  return { pdf, filename: `${(inv.invoice_number || "invoice").replace(/\//g, "-")}.pdf` };
}
