import React from "react";
import { Document, Image, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import type { PoolClient } from "pg";
import { splitBillImageNote } from "@/lib/ledger/party-ledger";
import { fetchImageForPdf, shopLogoForPdf } from "@/lib/pdf/image-helper";
import type { TenantRow } from "@/types/database";

/** Reads one purchase bill. Call inside a tenant transaction, then render outside it. */
export async function loadPurchaseForPdf(client: PoolClient, tenant: TenantRow, purchaseId: string) {
  const billRes = await client.query<{
    bill_number: string | null;
    total_amount: string;
    paid_amount: string;
    notes: string | null;
    created_at: Date;
    branch_name: string;
    supplier_name: string;
    supplier_phone: string | null;
    supplier_gstin: string | null;
    supplier_address: string | null;
  }>(
    `SELECT po.bill_number, po.total_amount, po.paid_amount, po.notes, po.created_at,
            b.name AS branch_name,
            s.name AS supplier_name, s.phone AS supplier_phone, s.gstin AS supplier_gstin, s.address AS supplier_address
     FROM public.purchase_orders po
     JOIN public.branches b ON b.id = po.branch_id
     JOIN public.suppliers s ON s.id = po.supplier_id
     WHERE po.id = $1 AND po.tenant_id = $2`,
    [purchaseId, tenant.id]
  );
  const bill = billRes.rows[0];
  if (!bill) return null;
  const items = await client.query<{
    item_description: string;
    qty: string;
    unit_cost: string;
    line_total: string;
  }>(
    `SELECT item_description, qty, unit_cost, line_total
     FROM public.purchase_items WHERE purchase_order_id = $1 AND tenant_id = $2
     ORDER BY item_description`,
    [purchaseId, tenant.id]
  );
  return { bill, items: items.rows };
}

export type PurchasePdfSource = NonNullable<Awaited<ReturnType<typeof loadPurchaseForPdf>>>;

const s = StyleSheet.create({
  page: { padding: 28, fontSize: 9, fontFamily: "Helvetica", color: "#171717" },
  header: { flexDirection: "row", justifyContent: "space-between", borderBottomWidth: 1.5, borderBottomColor: "#171717", paddingBottom: 10, marginBottom: 12 },
  title: { fontSize: 16, fontWeight: "bold" },
  muted: { fontSize: 8, color: "#52525b", marginTop: 2 },
  party: { backgroundColor: "#f4f4f5", borderRadius: 4, padding: 8, marginBottom: 12 },
  row: { flexDirection: "row", borderBottomWidth: 0.5, borderBottomColor: "#e4e4e7", paddingVertical: 5 },
  th: { fontWeight: "bold", backgroundColor: "#f4f4f5" },
  name: { flex: 4, paddingHorizontal: 4 },
  num: { flex: 1.2, textAlign: "right", paddingHorizontal: 4 },
  totals: { marginTop: 12, alignSelf: "flex-end", width: 220 },
  totalLine: { flexDirection: "row", justifyContent: "space-between", marginBottom: 3 },
  grand: { fontSize: 11, fontWeight: "bold", borderTopWidth: 1, borderTopColor: "#171717", paddingTop: 4, marginTop: 2 },
});

// The built-in PDF font has no rupee sign, so amounts are written as "Rs.".
const rs = (n: number) => `Rs.${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export async function renderPurchasePdf(
  tenant: TenantRow,
  data: PurchasePdfSource
): Promise<{ pdf: Buffer; filename: string }> {
  const { bill, items } = data;
  const number = bill.bill_number || "PURCHASE";
  const { cleanNote, billImageUrl } = splitBillImageNote(bill.notes);
  const photo = billImageUrl ? await fetchImageForPdf(billImageUrl) : null;
  const logo = await shopLogoForPdf(tenant.brand_config);
  const total = Number(bill.total_amount);
  const paid = Number(bill.paid_amount);
  const date = new Date(bill.created_at).toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
  });

  const doc = (
    <Document>
      <Page size="A4" style={s.page}>
        <View style={s.header}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            {/* eslint-disable-next-line jsx-a11y/alt-text */}
            {logo ? <Image src={logo} style={{ width: 44, height: 44, objectFit: "contain" }} /> : null}
            <View>
              <Text style={s.title}>{tenant.name}</Text>
              <Text style={s.muted}>PURCHASE BILL - Received at {bill.branch_name}</Text>
            </View>
          </View>
          <View style={{ alignItems: "flex-end" }}>
            <Text style={{ fontSize: 12, fontWeight: "bold" }}>{number}</Text>
            <Text style={s.muted}>Date: {date}</Text>
          </View>
        </View>

        <View style={s.party}>
          <Text style={{ fontSize: 7.5, fontWeight: "bold", color: "#52525b" }}>SUPPLIER</Text>
          <Text style={{ fontWeight: "bold", marginTop: 2 }}>{bill.supplier_name}</Text>
          {bill.supplier_phone ? <Text style={s.muted}>Phone: {bill.supplier_phone}</Text> : null}
          {bill.supplier_address ? <Text style={s.muted}>{bill.supplier_address}</Text> : null}
          {bill.supplier_gstin ? <Text style={s.muted}>GSTIN: {bill.supplier_gstin}</Text> : null}
        </View>

        <View style={[s.row, s.th]}>
          <Text style={s.name}>Item</Text>
          <Text style={s.num}>Qty</Text>
          <Text style={s.num}>Rate</Text>
          <Text style={s.num}>Amount</Text>
        </View>
        {items.map((it, i) => (
          <View key={i} style={s.row} wrap={false}>
            <Text style={s.name}>{it.item_description}</Text>
            <Text style={s.num}>{Number(it.qty).toLocaleString("en-IN")}</Text>
            <Text style={s.num}>{rs(Number(it.unit_cost))}</Text>
            <Text style={s.num}>{rs(Number(it.line_total))}</Text>
          </View>
        ))}

        <View style={s.totals}>
          <View style={[s.totalLine, s.grand]}>
            <Text>Total</Text>
            <Text>{rs(total)}</Text>
          </View>
          <View style={s.totalLine}>
            <Text>Paid</Text>
            <Text>{rs(paid)}</Text>
          </View>
          <View style={s.totalLine}>
            <Text>Balance</Text>
            <Text>{rs(Math.max(0, total - paid))}</Text>
          </View>
        </View>

        {cleanNote ? <Text style={[s.muted, { marginTop: 16 }]}>Notes: {cleanNote}</Text> : null}
      </Page>
      {photo ? (
        <Page size="A4" style={s.page}>
          <Text style={{ fontWeight: "bold", marginBottom: 8 }}>Supplier bill photo - {number}</Text>
          {/* eslint-disable-next-line jsx-a11y/alt-text */}
          <Image src={photo} style={{ width: "100%", height: 740, objectFit: "contain" }} />
        </Page>
      ) : null}
    </Document>
  );

  return { pdf: Buffer.from(await renderToBuffer(doc)), filename: `${number.replace(/[^a-zA-Z0-9._-]+/g, "-")}.pdf` };
}
