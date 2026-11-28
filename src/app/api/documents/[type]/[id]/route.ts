import { NextResponse, type NextRequest } from "next/server";
import { assertAccess } from "@/lib/auth/access";
import { getServerSessionContext } from "@/lib/auth/session";
import { loadInvoiceForPdf, renderInvoicePdf } from "@/lib/billing/invoice-pdf";
import { loadPurchaseForPdf, renderPurchasePdf } from "@/lib/billing/purchase-pdf";
import { withTenantTx } from "@/lib/db";
import { isDesktopMode } from "@/lib/env";
import { renderCataloguePdfBuffer, renderChallanPdfBuffer } from "@/lib/pdf/documents";
import { mapInBatches } from "@/lib/async";
import { fetchImageForPdf, shopLogoForPdf } from "@/lib/pdf/image-helper";
import { deriveThumbKey, getPublicAssetUrl } from "@/lib/storage/s3-client";

export const runtime = "nodejs";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ type: string; id: string }> }
) {
  const { type, id } = await context.params;
  const ctx = await getServerSessionContext();
  if (!ctx || !ctx.tenant) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (type === "invoice") {
    try {
      assertAccess(ctx, "billing.view");
    } catch (err) {
      return NextResponse.json({ error: err instanceof Error ? err.message : "Forbidden" }, { status: 403 });
    }

    const invData = await withTenantTx(
      { tenantId: ctx.tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
      (client) => loadInvoiceForPdf(client, ctx.tenant!, id)
    );
    if (!invData) return NextResponse.json({ error: "Invoice not found" }, { status: 404 });
    const { pdf, filename } = await renderInvoicePdf(ctx.tenant, invData);

    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${filename}"`,
      },
    });
  }

  if (type === "purchase") {
    try {
      assertAccess(ctx, "suppliers.manage");
    } catch (err) {
      return NextResponse.json({ error: err instanceof Error ? err.message : "Forbidden" }, { status: 403 });
    }

    const purchase = await withTenantTx(
      { tenantId: ctx.tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
      (client) => loadPurchaseForPdf(client, ctx.tenant!, id)
    );
    if (!purchase) return NextResponse.json({ error: "Purchase bill not found" }, { status: 404 });
    const { pdf, filename } = await renderPurchasePdf(ctx.tenant, purchase);

    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${filename}"`,
      },
    });
  }

  if (type === "challan") {
    try {
      assertAccess(ctx, "transfers.receive");
    } catch (err) {
      return NextResponse.json({ error: err instanceof Error ? err.message : "Forbidden" }, { status: 403 });
    }

    const trData = await withTenantTx(
      { tenantId: ctx.tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
      async (client) => {
        const trRes = await client.query(
          `SELECT st.*, fb.name AS from_name, fb.address AS from_addr, fb.gstin AS from_gstin,
                  tb.name AS to_name, tb.address AS to_addr, tb.gstin AS to_gstin
           FROM public.stock_transfers st
           JOIN public.branches fb ON fb.id = st.from_branch_id
           JOIN public.branches tb ON tb.id = st.to_branch_id
           WHERE st.id = $1 AND st.tenant_id = $2`,
          [id, ctx.tenant!.id]
        );
        if (trRes.rows.length === 0) return null;
        const itemsRes = await client.query(
          `SELECT sti.*, pv.sku, p.name AS product_name
           FROM public.stock_transfer_items sti
           JOIN public.product_variants pv ON pv.id = sti.variant_id
           JOIN public.products p ON p.id = pv.product_id
           WHERE sti.transfer_id = $1 AND sti.tenant_id = $2`,
          [id, ctx.tenant!.id]
        );
        return { tr: trRes.rows[0], items: itemsRes.rows };
      }
    );

    if (!trData) return NextResponse.json({ error: "Transfer document not found" }, { status: 404 });

    const { tr, items } = trData;
    const pdf = await renderChallanPdfBuffer({
      tenantName: ctx.tenant.name,
      logoUrl: await shopLogoForPdf(ctx.tenant.brand_config),
      docNumber: tr.doc_number,
      docType: tr.doc_type,
      status: tr.status,
      createdAt: tr.created_at,
      fromName: tr.from_name,
      fromAddress: tr.from_addr,
      fromGstin: tr.from_gstin,
      toName: tr.to_name,
      toAddress: tr.to_addr,
      toGstin: tr.to_gstin,
      transportName: tr.transport_name,
      lrNumber: tr.lr_number,
      vehicleNo: tr.vehicle_no,
      ewayBillNo: tr.eway_bill_no,
      transferValue: Number(tr.transfer_value),
      igstAmount: Number(tr.igst_amount),
      items: items.map((it) => ({
        product_name: it.product_name,
        sku: it.sku,
        qty_sent: Number(it.qty_sent),
        qty_received: Number(it.qty_received),
        transfer_price: Number(it.transfer_price),
      })),
    });

    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${String(tr.doc_number || "challan").replace(/\//g, "-")}.pdf"`,
      },
    });
  }

  if (type === "catalogue") {
    try {
      assertAccess(ctx, "catalogue.export");
    } catch (err) {
      return NextResponse.json({ error: err instanceof Error ? err.message : "Forbidden" }, { status: 403 });
    }
    const onlyNew = request.nextUrl.searchParams.get("new_only") === "1";
    const priceMode = (request.nextUrl.searchParams.get("price") || ctx.tenant.storefront_config?.catalogue_price_display || "retail") as
      | "retail"
      | "wholesale"
      | "hide";
    const title = request.nextUrl.searchParams.get("title") || "New Arrivals Catalogue";

    const rows = await withTenantTx(
      { tenantId: ctx.tenant.id, isPlatformAdmin: ctx.user.is_platform_admin },
      async (client) => {
        const res = await client.query<{
          id: string;
          name: string;
          model_code: string;
          category: string | null;
          brand: string | null;
          description: string | null;
          is_new_arrival: boolean;
          custom_fields: Record<string, unknown> | null;
          primary_image_key: string | null;
          selling_price: string | null;
          wholesale_price: string | null;
          sizes: string[];
        }>(
          `SELECT p.id, p.name, p.model_code, p.category, p.brand, p.description,
                  p.is_new_arrival, p.custom_fields, p.primary_image_key,
                  MIN(pv.selling_price)::text AS selling_price,
                  MIN(pv.wholesale_price)::text AS wholesale_price,
                  COALESCE(
                    ARRAY_AGG(DISTINCT NULLIF(TRIM(pv.attributes->>'size'), ''))
                      FILTER (WHERE NULLIF(TRIM(pv.attributes->>'size'), '') IS NOT NULL),
                    '{}'::text[]
                  ) AS sizes
           FROM public.products p
           LEFT JOIN public.product_variants pv ON pv.product_id = p.id AND pv.is_active = true
           WHERE p.tenant_id = $1 AND p.is_active = true
             ${onlyNew ? "AND p.is_new_arrival = true" : ""}
           GROUP BY p.id
           ORDER BY p.is_new_arrival DESC, p.updated_at DESC
           LIMIT ${isDesktopMode() ? 100000 : 150}`,
          [ctx.tenant!.id]
        );
        return res.rows;
      }
    );

    const cfg = ctx.tenant.storefront_config;
    const logoRaw =
      ctx.tenant.brand_config?.logo_pdf_data_url ||
      (ctx.tenant.brand_config?.logo_key ? getPublicAssetUrl(ctx.tenant.brand_config.logo_key) : null);
    const [logoDataUri, productImages] = await Promise.all([
      fetchImageForPdf(logoRaw, { format: "png", maxDim: 160 }),
      mapInBatches(rows, 16, async (r) => {
        if (!r.primary_image_key) return null;
        const thumbUrl = getPublicAssetUrl(deriveThumbKey(r.primary_image_key));
        const converted = await fetchImageForPdf(thumbUrl, { format: "jpeg", maxDim: 420 });
        if (converted) return converted;
        return fetchImageForPdf(getPublicAssetUrl(r.primary_image_key), { format: "jpeg", maxDim: 420 });
      }),
    ]);

    const pdf = await renderCataloguePdfBuffer({
      tenantName: ctx.tenant.name,
      logoUrl: logoDataUri,
      title: title.replace(/\u2014/g, "-"),
      subtitle: (cfg?.hero_subtitle || "").replace(/\u2014/g, "-"),
      whatsapp: cfg?.whatsapp_number || "",
      // Never print a broken 127.0.0.1 localhost link on customer-facing offline desktop PDF catalogues
      catalogueUrl: isDesktopMode()
        ? ctx.tenant.custom_domain
          ? `https://${ctx.tenant.custom_domain}`
          : undefined
        : `${request.nextUrl.origin}/s/${ctx.tenant.slug}`,
      priceLabel: priceMode === "wholesale" ? "Wholesale" : priceMode === "hide" ? "Hide" : "Retail",
      items: rows.map((r, idx) => {
        const rawCarton = Number(r.custom_fields?.pcs_per_carton ?? 0);
        return {
          name: r.name,
          modelCode: r.model_code,
          category: r.category,
          brand: (cfg?.show_brand ?? true) ? r.brand : null,
          description: (cfg?.show_description ?? true) ? r.description : null,
          isNewArrival: r.is_new_arrival,
          pcsPerCarton: (cfg?.show_carton_info ?? true) && Number.isFinite(rawCarton) && rawCarton > 0 ? rawCarton : null,
          sizes: (cfg?.show_sizes ?? true) && r.sizes?.length ? r.sizes.slice(0, 8).join(", ") : undefined,
          imageUrl: productImages[idx] ?? null,
          price:
            priceMode === "hide"
              ? null
              : Number(priceMode === "wholesale" ? r.wholesale_price : r.selling_price) || 0,
        };
      }),
    });

    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${ctx.tenant.slug}-catalogue.pdf"`,
      },
    });
  }

  return NextResponse.json({ error: "Unsupported document type" }, { status: 400 });
}
