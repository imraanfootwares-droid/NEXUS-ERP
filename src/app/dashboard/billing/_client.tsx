"use client";

import React, { useState } from "react";
import Link from "next/link";
import { WhatsAppBillButton } from "@/components/billing/whatsapp-bill-button";
import { useRouter } from "next/navigation";
import { Ban, Download, Edit, Eye, History, IndianRupee, Loader2, Printer, RotateCcw, Trash2 } from "lucide-react";
import { InvoiceRenderer } from "@/components/billing/invoice-renderer";
import { RevisionHistoryDialog } from "@/components/billing/revision-history-dialog";
import { toast } from "sonner";
import { InlineRowsSkeleton } from "@/components/ui/page-skeletons";
import {
  cancelBillAction,
  deleteBillAction,
  deleteDraftInvoiceAction,
  getInvoiceItemsForReturnAction,
  getInvoicePreviewAction,
  receiveBillPaymentAction,
  returnBillAction,
} from "@/actions/billing";
import { calculateReplacement } from "@/lib/billing/bill-math";
import { isLocalDesktopApp } from "@/lib/offline/connectivity";
import { DataTable, type ColumnDef } from "@/components/ui/data-table";
import { Form, Badge, Button, Dialog, Input, Label, Select } from "@/components/ui/primitives";

interface InvoiceListRow {
  id: string;
  invoice_number: string | null;
  invoice_type: string;
  branch_name: string;
  customer_name: string;
  customer_id: string | null;
  grand_total: string;
  paid_amount: string;
  due_amount: string;
  status: string;
  has_oversold: boolean;
  created_at: string;
  creator_name: string | null;
  creator_login: string | null;
  creator_role: string | null;
}

interface ReturnLineItem {
  id: string;
  variant_id: string | null;
  product_name: string;
  sku: string | null;
  hsn_code: string | null;
  /** Quantity on the bill, and how much of it can still be returned. */
  sold_qty: number;
  left_qty: number;
  return_qty: number;
  unit_price: number;
  taxable_value: number;
  gst_rate: number;
  cgst: number;
  sgst: number;
  igst: number;
  line_total: number;
}

export function BillingLedgerClient({
  invoices,
  canEdit,
  canCancel,
  canReturn,
  canUseHistory = false,
  canReceive = false,
  hasTrash = false,
}: {
  invoices: InvoiceListRow[];
  canEdit: boolean;
  canCancel: boolean;
  canReturn: boolean;
  canUseHistory?: boolean;
  canReceive?: boolean;
  /** Deleted bills go to Trash, where they can be restored. */
  hasTrash?: boolean;
}) {
  const router = useRouter();
  const [onlyOversold, setOnlyOversold] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<InvoiceListRow | null>(null);
  const [historyTarget, setHistoryTarget] = useState<{
    id: string;
    label: string;
    canRevert: boolean;
  } | null>(null);
  const [activityOpen, setActivityOpen] = useState(false);
  const [previewRow, setPreviewRow] = useState<InvoiceListRow | null>(null);
  const [previewData, setPreviewData] = useState<Awaited<ReturnType<typeof getInvoicePreviewAction>> | null>(null);
  const previewReqRef = React.useRef(0);

  const openPreview = async (r: InvoiceListRow) => {
    const req = ++previewReqRef.current;
    setPreviewRow(r);
    setPreviewData(null);
    try {
      const res = await getInvoicePreviewAction(r.id);
      if (req === previewReqRef.current) setPreviewData(res);
    } catch {
      // The request itself failed. Say which part is not working.
      const answering = await fetch("/api/health", { cache: "no-store" }).then(
        () => true,
        () => false
      );
      const error = answering
        ? "This page is out of date. Press Reload page, then open the preview again."
        : isLocalDesktopApp()
          ? "Nexus ERP is not answering on this PC. Close the app, open it again and retry."
          : "The server cannot be reached. Check that it is running and you are online, then press Try again.";
      if (req === previewReqRef.current) setPreviewData({ ok: false, error });
    }
  };
  const closePreview = () => {
    previewReqRef.current++;
    setPreviewRow(null);
    setPreviewData(null);
  };
  const [cancelReason, setCancelReason] = useState("");

  const [returnTarget, setReturnTarget] = useState<InvoiceListRow | null>(null);
  const [returnLoading, setReturnLoading] = useState(false);
  const [returnItems, setReturnItems] = useState<ReturnLineItem[]>([]);
  type ReturnData = Awaited<ReturnType<typeof getInvoiceItemsForReturnAction>>;
  const [exchangeOptions, setExchangeOptions] = useState<ReturnData["exchangeOptions"]>([]);
  const [returnBill, setReturnBill] = useState<ReturnData["invoice"] | null>(null);
  const [refundMode, setRefundMode] = useState<"cash" | "upi" | "card" | "bank_transfer">("cash");
  const returnKeyRef = React.useRef("");
  const [payTarget, setPayTarget] = useState<InvoiceListRow | null>(null);
  const [payAmount, setPayAmount] = useState("");
  const [payMode, setPayMode] = useState<"cash" | "upi" | "card" | "bank_transfer">("cash");
  const hasCustomer = Boolean(returnBill?.customer_id);
  const [settlementMode, setSettlementMode] = useState<"refund" | "credit_balance">("refund");
  const [exchangePaymentMode, setExchangePaymentMode] = useState<"cash" | "upi" | "card" | "bank_transfer">("cash");
  const [exchangeVariantId, setExchangeVariantId] = useState("");
  const [exchangeQty, setExchangeQty] = useState(1);
  const [returnNotes, setReturnNotes] = useState("Counter return");

  const openReturnModal = async (inv: InvoiceListRow) => {
    setReturnTarget(inv);
    setReturnLoading(true);
    setExchangeVariantId("");
    setExchangeQty(1);
    setSettlementMode("refund");
    setRefundMode("cash");
    setReturnBill(null);
    returnKeyRef.current = crypto.randomUUID();
    try {
      const res = await getInvoiceItemsForReturnAction(inv.id);
      setReturnBill(res.invoice);
      setExchangeOptions(res.exchangeOptions);
      setReturnItems(
        res.items.map((it) => ({
          id: it.id,
          variant_id: it.variant_id,
          product_name: it.product_name,
          sku: it.sku,
          hsn_code: it.hsn_code,
          sold_qty: Number(it.qty),
          left_qty: Math.max(0, Number(it.qty) - Number(it.already_returned || 0)),
          return_qty: 0,
          unit_price: Number(it.unit_price),
          taxable_value: Number(it.taxable_value),
          gst_rate: Number(it.gst_rate),
          cgst: Number(it.cgst),
          sgst: Number(it.sgst),
          igst: Number(it.igst),
          line_total: Number(it.line_total),
        }))
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load invoice items");
      setReturnTarget(null);
    } finally {
      setReturnLoading(false);
    }
  };

  const selectedReturnLines = returnItems.filter((it) => it.return_qty > 0);
  const computedReturnTotals = selectedReturnLines.reduce(
    (acc, it) => {
      // Saved amounts are for the whole line, so share them by the line's full quantity.
      const ratio = it.sold_qty > 0 ? it.return_qty / it.sold_qty : 0;
      acc.taxable += it.taxable_value * ratio;
      acc.cgst += it.cgst * ratio;
      acc.sgst += it.sgst * ratio;
      acc.igst += it.igst * ratio;
      acc.total += it.line_total * ratio;
      return acc;
    },
    { taxable: 0, cgst: 0, sgst: 0, igst: 0, total: 0 }
  );
  const selectedExchangeVariant = exchangeOptions.find((v) => v.id === exchangeVariantId) ?? null;
  const exchangeValue =
    selectedExchangeVariant && returnBill
      ? calculateReplacement({
          invoiceType: returnBill.invoice_type,
          taxMode: returnBill.tax_mode,
          supplyType: returnBill.supply_type,
          qty: Math.max(1, exchangeQty),
          variant: selectedExchangeVariant,
          wholesaleCustomer: returnBill.customer_type === "wholesale",
        }).grand_total
      : 0;
  // Rounding must never give back more, or leave a rupee behind, when the rest of a bill is returned.
  const billLeft = returnBill ? Math.max(0, Number(returnBill.grand_total) - Number(returnBill.returned_total)) : 0;
  const returningTheRest =
    selectedReturnLines.length > 0 && returnItems.every((it) => it.return_qty === it.left_qty);
  const computedRounded = Math.round(computedReturnTotals.total);
  const roundedReturnValue =
    returnBill && (computedRounded > billLeft || (returningTheRest && Math.abs(billLeft - computedRounded) <= 1))
      ? billLeft
      : computedRounded;
  const exchangeNetDiff = selectedExchangeVariant ? exchangeValue - roundedReturnValue : -roundedReturnValue;
  const comesOffDue = !selectedExchangeVariant && hasCustomer ? Math.min(Number(returnBill?.due_amount ?? 0), roundedReturnValue) : 0;
  const refundDue = selectedExchangeVariant ? Math.max(0, -exchangeNetDiff) : Math.max(0, roundedReturnValue - comesOffDue);

  // A cancelled bill no longer holds any stock, so there is nothing left to review (same count as Home).
  const needsReview = (i: InvoiceListRow) => i.has_oversold && i.status !== "cancelled";
  const filtered = onlyOversold ? invoices.filter(needsReview) : invoices;
  const oversoldCount = invoices.filter(needsReview).length;

  const columns: ColumnDef<InvoiceListRow>[] = [
    {
      key: "no",
      header: "Invoice #",
      mobilePrimary: true,
      sortValue: (r) => r.invoice_number || "DRAFT",
      render: (r) => (
        <div>
          <span className="font-semibold text-slate-900">{r.invoice_number || "DRAFT"}</span>
          {r.invoice_type === "sale" && (
            <Badge className="ml-1.5 bg-sky-50 text-sky-800 shadow-[0_0_0_1px_rgba(2,132,199,.25)]">GST Bill</Badge>
          )}
          {r.invoice_type === "estimate_bill_of_supply" && (
            <Badge className="ml-1.5 bg-amber-50 text-amber-800 shadow-[0_0_0_1px_rgba(217,119,6,.3)]">Normal Bill</Badge>
          )}
          {r.invoice_type === "return_credit_note" && <Badge variant="info" className="ml-1.5">Credit Note</Badge>}
          {r.has_oversold && <Badge variant="danger" className="ml-1.5">Oversold</Badge>}
          <div className="text-[11px] text-slate-500">{r.branch_name}</div>
        </div>
      ),
    },
    {
      key: "customer",
      header: "Customer & Date/Time",
      sortValue: (r) => r.customer_name,
      render: (r) => (
        <div>
          <span className="font-medium">{r.customer_name}</span>
          <div className="font-mono text-[11px] text-slate-500" suppressHydrationWarning>
            {new Date(r.created_at).toLocaleString("en-IN", {
              timeZone: "Asia/Kolkata",
              dateStyle: "medium",
              timeStyle: "short",
            })}
          </div>
        </div>
      ),
    },
    {
      key: "built_by",
      header: "Built By",
      sortValue: (r) => r.creator_name || "",
      render: (r) =>
        r.creator_name ? (
          <div>
            <span className="font-medium text-slate-900">{r.creator_name}</span>
            <div className="text-[11px] text-slate-500">
              {r.creator_login ? (r.creator_login.includes("@") ? r.creator_login : `@${r.creator_login}`) : ""}
              {r.creator_role ? ` • ${r.creator_role.replace("_", " ")}` : ""}
            </div>
          </div>
        ) : (
          <span className="text-xs text-slate-400">—</span>
        ),
    },
    {
      key: "total",
      header: "Amount",
      sortValue: (r) => Number(r.grand_total),
      render: (r) => (
        <div>
          <span className="font-semibold">₹{Number(r.grand_total).toLocaleString("en-IN")}</span>
          {Number(r.due_amount) > 0 && (
            <div className="text-[11px] text-amber-700">Due: ₹{Number(r.due_amount).toLocaleString("en-IN")}</div>
          )}
        </div>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (r) => (
        <Badge
          variant={
            r.status === "paid"
              ? "success"
              : r.status === "cancelled"
              ? "danger"
              : r.status === "draft"
              ? "info"
              : "warning"
          }
        >
          {r.status}
        </Badge>
      ),
    },
    {
      key: "actions",
      header: "Actions",
      render: (r) => (
        <div className="flex flex-wrap gap-1.5">
          {r.status === "draft" && canEdit && (
            <>
              <Link
                href={`/dashboard/billing/new?draft=${r.id}`}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <Edit className="h-3.5 w-3.5" /> Edit
              </Link>
              <button
                type="button"
                title="Delete Draft"
                onClick={async (e) => {
                  const btn = e.currentTarget;
                  if (btn.disabled) return;
                  if (!confirm("Delete this draft bill permanently?")) return;
                  btn.disabled = true;
                  try {
                    await deleteDraftInvoiceAction(r.id);
                    toast.success("Draft deleted.");
                    router.refresh();
                  } catch {
                    toast.error("Could not delete this draft. Please try again.");
                  } finally {
                    btn.disabled = false;
                  }
                }}
                className="inline-flex items-center rounded-lg bg-white p-1.5 text-rose-600 shadow-[0_0_0_1px_rgba(0,0,0,.08)] transition-colors hover:bg-rose-50 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </>
          )}
          {r.status !== "draft" && r.status !== "cancelled" && r.invoice_type !== "return_credit_note" && canEdit && canUseHistory && (
            <Link
              href={`/dashboard/billing/new?edit=${r.id}`}
              className="inline-flex items-center gap-1 rounded-md border border-sky-200 bg-sky-50 px-2 py-1 text-xs font-medium text-sky-800 hover:bg-sky-100"
              title="Edit this bill (auto-updates stock, balance & history)"
            >
              <Edit className="h-3.5 w-3.5" /> Edit
            </Link>
          )}
          {r.status !== "draft" && r.status !== "cancelled" && (
            <WhatsAppBillButton kind="invoice" billId={r.id} compact />
          )}
          <button
            type="button"
            onClick={() => void openPreview(r)}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-xs hover:bg-slate-50"
            title="See the bill before printing"
          >
            <Eye className="h-3.5 w-3.5" /> Preview
          </button>
          <Link
            href={`/dashboard/billing/${r.id}/print`}
            className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-xs hover:bg-slate-50"
          >
            <Printer className="h-3.5 w-3.5" /> Print
          </Link>
          {r.status !== "draft" && canUseHistory && (
            <button
              type="button"
              onClick={() =>
                setHistoryTarget({
                  id: r.id,
                  label: r.invoice_number || "Bill",
                  canRevert: canEdit && r.status !== "cancelled" && r.invoice_type !== "return_credit_note",
                })
              }
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
              title="View edit history & revert to previous versions"
            >
              <History className="h-3.5 w-3.5" /> History
            </button>
          )}
          {r.status !== "draft" && r.status !== "cancelled" && r.invoice_type === "sale" && canReturn && (
            <Button size="sm" variant="outline" onClick={() => openReturnModal(r)}>
              <RotateCcw className="h-3.5 w-3.5" /> Return / Exchange
            </Button>
          )}
          {canReceive && Number(r.due_amount) > 0 && !["draft", "cancelled"].includes(r.status) && r.invoice_type !== "return_credit_note" && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setPayTarget(r);
                setPayAmount(String(Number(r.due_amount)));
                setPayMode("cash");
              }}
            >
              <IndianRupee className="h-3.5 w-3.5" /> Receive
            </Button>
          )}
          {r.status !== "cancelled" && r.invoice_type !== "return_credit_note" && canCancel && (
            <Button size="sm" variant="ghost" title="Cancel / Void Bill" onClick={() => setCancelTarget(r)}>
              <Ban className="h-3.5 w-3.5 text-amber-600" />
            </Button>
          )}
          {r.status !== "draft" && r.invoice_type !== "return_credit_note" && canCancel && canUseHistory && (
            <button
              type="button"
              title={hasTrash ? "Move bill to Trash (restores stock & balance)" : "Delete bill permanently (restores stock & balance)"}
              onClick={async (e) => {
                const btn = e.currentTarget;
                if (btn.disabled) return;
                if (
                  !confirm(
                    hasTrash
                      ? `Move bill ${r.invoice_number || ""} to Trash?\n\nStock & customer balance will be reversed. You can restore it from Trash.`
                      : `Delete bill ${r.invoice_number || ""} permanently?\n\nStock & customer balance will be reversed and a record will stay in Change History.`
                  )
                ) {
                  return;
                }
                btn.disabled = true;
                try {
                  const res = await deleteBillAction(r.id);
                  if (!res.ok) {
                    toast.error(res.error);
                    return;
                  }
                  toast.success(`Bill ${r.invoice_number || ""} ${hasTrash ? "moved to Trash" : "deleted"} & stock restored.`);
                  router.refresh();
                } catch {
                  toast.error("Could not delete this bill. Please try again.");
                } finally {
                  btn.disabled = false;
                }
              }}
              className="inline-flex cursor-pointer items-center rounded-md border border-rose-200 bg-white p-1.5 text-rose-600 hover:bg-rose-50 disabled:cursor-wait disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-3">
      <DataTable
        data={filtered}
        columns={columns}
        rowKey={(r) => r.id}
        searchPlaceholder="Search bill number or customer..."
        searchFilter={(r, q) =>
          (r.invoice_number ?? "draft").toLowerCase().includes(q) ||
          r.customer_name.toLowerCase().includes(q)
        }
        actions={
          canUseHistory || oversoldCount > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              {canUseHistory && (
                <Button size="sm" variant="outline" onClick={() => setActivityOpen(true)}>
                  <History className="h-3.5 w-3.5" /> Change &amp; Delete History
                </Button>
              )}
              {oversoldCount > 0 && (
                <Button
                  size="sm"
                  variant={onlyOversold ? "danger" : "outline"}
                  onClick={() => setOnlyOversold(!onlyOversold)}
                >
                  Oversold Offline Bills ({oversoldCount})
                </Button>
              )}
            </div>
          ) : undefined
        }
      />

      <Dialog
        open={Boolean(previewRow)}
        onClose={closePreview}
        title={`Bill Preview — ${previewRow?.invoice_number || "Draft"}`}
        maxWidth="max-w-4xl"
      >
        <div className="space-y-3">
          <div className="max-h-[70dvh] overflow-auto rounded-xl bg-slate-100 p-2 sm:p-4">
            {!previewData ? (
              <div className="flex items-center justify-center gap-2 py-16 text-sm text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin" /> Opening bill…
              </div>
            ) : previewData.ok ? (
              <InvoiceRenderer format={previewData.format} config={previewData.config} data={previewData.data} />
            ) : (
              <div className="flex flex-col items-center gap-3 py-16">
                <p className="max-w-md text-center text-sm text-rose-600">{previewData.error}</p>
                <div className="flex gap-2">
                  <Button variant="outline" onClick={() => previewRow && void openPreview(previewRow)}>Try again</Button>
                  <Button variant="outline" onClick={() => window.location.reload()}>Reload page</Button>
                </div>
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button variant="outline" onClick={closePreview}>Close</Button>
            {previewRow && (
              <>
                <a
                  href={`/api/documents/invoice/${previewRow.id}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-white px-3.5 text-[13px] font-medium text-[#27272a] shadow-[0_1px_2px_rgba(0,0,0,.05),0_0_0_1px_rgba(0,0,0,.08)] hover:bg-[#fafafa] md:min-h-[34px]"
                >
                  <Download className="h-4 w-4" /> Download PDF
                </a>
                {previewRow.status !== "draft" && previewRow.status !== "cancelled" && (
                  <WhatsAppBillButton kind="invoice" billId={previewRow.id} />
                )}
                <Link
                  href={`/dashboard/billing/${previewRow.id}/print`}
                  className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#171717] px-3.5 text-[13px] font-medium text-white hover:bg-[#2a2a2a] md:min-h-[34px]"
                >
                  <Printer className="h-4 w-4" /> Print
                </Link>
              </>
            )}
          </div>
        </div>
      </Dialog>

      <Dialog
        open={Boolean(cancelTarget)}
        onClose={() => setCancelTarget(null)}
        title={`Cancel ${cancelTarget?.invoice_number || "Draft"}`}
      >
        <Form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!cancelTarget) return;
            const res = await cancelBillAction(cancelTarget.id, cancelReason);
            if (!res.ok) {
              toast.error(res.error);
              return;
            }
            toast.success("Invoice cancelled & stock restocked.");
            setCancelTarget(null);
            setCancelReason("");
            router.refresh();
          }}
          className="space-y-3"
        >
          <div>
            <Label>Reason for Cancellation</Label>
            <Input value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} required />
          </div>
          <Button type="submit" variant="danger" className="w-full">Confirm Void &amp; Restock</Button>
        </Form>
      </Dialog>

      <Dialog
        open={Boolean(returnTarget)}
        onClose={() => setReturnTarget(null)}
        title={`Return Credit Note & Size Exchange — ${returnTarget?.invoice_number ?? ""}`}
        maxWidth="max-w-2xl"
      >
        {returnLoading ? (
          <InlineRowsSkeleton label="Loading invoice line items" />
        ) : (
          <Form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!returnTarget || selectedReturnLines.length === 0) {
                toast.error("Select at least one item quantity to return.");
                return;
              }
              try {
                const roundedTotal = roundedReturnValue;
                const res = await returnBillAction({
                  idempotency_key: returnKeyRef.current,
                  parent_invoice_id: returnTarget.id,
                  subtotal: Number(computedReturnTotals.taxable.toFixed(2)),
                  taxable_amount: Number(computedReturnTotals.taxable.toFixed(2)),
                  cgst_amount: Number(computedReturnTotals.cgst.toFixed(2)),
                  sgst_amount: Number(computedReturnTotals.sgst.toFixed(2)),
                  igst_amount: Number(computedReturnTotals.igst.toFixed(2)),
                  round_off: Number((roundedTotal - computedReturnTotals.total).toFixed(2)),
                  grand_total: roundedTotal,
                  refund_paid: settlementMode === "refund" && !exchangeVariantId ? roundedTotal : 0,
                  refund_mode: refundMode,
                  credit_to_balance: settlementMode === "credit_balance" && hasCustomer && !exchangeVariantId ? roundedTotal : 0,
                  return_items: selectedReturnLines.map((it) => {
                    const ratio = it.sold_qty > 0 ? it.return_qty / it.sold_qty : 0;
                    return {
                      variant_id: it.variant_id,
                      product_name: it.product_name,
                      sku: it.sku,
                      hsn_code: it.hsn_code,
                      qty: it.return_qty,
                      unit_price: it.unit_price,
                      taxable_value: Number((it.taxable_value * ratio).toFixed(2)),
                      gst_rate: it.gst_rate,
                      cgst: Number((it.cgst * ratio).toFixed(2)),
                      sgst: Number((it.sgst * ratio).toFixed(2)),
                      igst: Number((it.igst * ratio).toFixed(2)),
                      line_total: Number((it.line_total * ratio).toFixed(2)),
                    };
                  }),
                  exchange_replacement: exchangeVariantId
                    ? {
                        variant_id: exchangeVariantId,
                        qty: exchangeQty,
                        payment_mode: exchangePaymentMode,
                        settlement_mode: settlementMode,
                      }
                    : null,
                  notes: exchangeVariantId ? `${returnNotes} (Exchange)` : returnNotes,
                });
                if (!res.ok) {
                  toast.error(res.error);
                  return;
                }
                const printId = res.exchangeInvoiceId ?? res.creditNoteId;
                toast.success(res.settlementLabel, {
                  duration: 12000,
                  action: { label: "Print", onClick: () => router.push(`/dashboard/billing/${printId}/print`) },
                });
                setReturnTarget(null);
                router.refresh();
              } catch {
                toast.error("The return could not be saved. Please try again.");
              }
            }}
            className="space-y-4"
          >
            <div className="space-y-2 max-h-56 overflow-y-auto">
              <p className="text-xs font-semibold text-slate-700">1. Select Items to Return (Auto-restocks original variant)</p>
              {returnItems.map((it, idx) => (
                <div key={it.id} className="rounded-lg border border-slate-200 p-2.5 text-xs flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900 truncate">{it.product_name}</p>
                    <p className="text-slate-500">
                      Sold: {it.sold_qty}
                      {it.left_qty < it.sold_qty ? ` (${it.sold_qty - it.left_qty} already returned)` : ""} • ₹{it.unit_price} • GST{" "}
                      {it.gst_rate}%
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-slate-500">Return Qty:</span>
                    <input
                      type="number"
                      min={0}
                      max={it.left_qty}
                      disabled={it.left_qty === 0}
                      aria-label={`Quantity of ${it.product_name} to return`}
                      value={it.return_qty}
                      onChange={(e) => {
                        const q = Math.min(it.left_qty, Math.max(0, Number(e.target.value) || 0));
                        setReturnItems((prev) => prev.map((row, i) => (i === idx ? { ...row, return_qty: q } : row)));
                      }}
                      className="w-16 min-h-[36px] rounded border border-slate-300 text-center font-semibold"
                    />
                  </div>
                </div>
              ))}
            </div>

            <div className="rounded-[10px] border border-sky-200 bg-sky-50/60 p-3 space-y-2">
              <p className="text-xs font-semibold text-sky-900">2. Optional: 1-Click Size / Variant Exchange</p>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                <div className="sm:col-span-3">
                  <Label>Replacement Size / Variant</Label>
                  <Select value={exchangeVariantId} onChange={(e) => setExchangeVariantId(e.target.value)}>
                    <option value="">No exchange (Credit Note / Refund only)</option>
                    {exchangeOptions.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.product_name} — {Object.values(v.attributes).join(" / ")} ({v.sku}) ₹{v.selling_price}
                      </option>
                    ))}
                  </Select>
                </div>
                {exchangeVariantId && (
                  <div>
                    <Label>Exchange Qty</Label>
                    <Input type="number" min={1} value={exchangeQty} onChange={(e) => setExchangeQty(Math.max(1, Number(e.target.value) || 1))} />
                  </div>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {selectedExchangeVariant && exchangeNetDiff > 0 ? (
                <div>
                  <Label>Customer Extra Payment Mode</Label>
                  <Select
                    value={exchangePaymentMode}
                    onChange={(e) => setExchangePaymentMode(e.target.value as "cash" | "upi" | "card" | "bank_transfer")}
                  >
                    <option value="cash">Cash</option>
                    <option value="upi">UPI</option>
                    <option value="card">Card</option>
                    <option value="bank_transfer">Bank Transfer</option>
                  </Select>
                </div>
              ) : (
                <div>
                  <Label>{selectedExchangeVariant ? "Refund Difference Mode" : "Settlement Mode"}</Label>
                  <Select value={settlementMode} onChange={(e) => setSettlementMode(e.target.value as "refund" | "credit_balance")}>
                    <option value="refund">Give the money back</option>
                    {hasCustomer && <option value="credit_balance">Add to Customer Credit Balance</option>}
                  </Select>
                </div>
              )}
              {settlementMode === "refund" && refundDue > 0 && (
                <div>
                  <Label>Money given back by</Label>
                  <Select value={refundMode} onChange={(e) => setRefundMode(e.target.value as typeof refundMode)}>
                    <option value="cash">Cash</option>
                    <option value="upi">UPI</option>
                    <option value="card">Card</option>
                    <option value="bank_transfer">Bank Transfer</option>
                  </Select>
                </div>
              )}
              <div>
                <Label>Note</Label>
                <Input value={returnNotes} onChange={(e) => setReturnNotes(e.target.value)} />
              </div>
            </div>

            <div className="space-y-1.5 rounded-lg bg-slate-900 text-white px-4 py-3 text-xs">
              <div className="flex justify-between items-center text-slate-300">
                <span>Returned Item Value (Restocked)</span>
                <span className="font-mono font-semibold">₹{roundedReturnValue.toLocaleString("en-IN")}</span>
              </div>
              {selectedExchangeVariant && (
                <div className="flex justify-between items-center text-slate-300">
                  <span>Replacement Item Value ({exchangeQty} × ₹{Number(selectedExchangeVariant.selling_price).toLocaleString("en-IN")})</span>
                  <span className="font-mono font-semibold">₹{exchangeValue.toLocaleString("en-IN")}</span>
                </div>
              )}
              <div className="flex justify-between items-center border-t border-slate-700 pt-2">
                <span className="font-semibold">
                  {selectedExchangeVariant
                    ? exchangeNetDiff > 0
                      ? "Customer Pays Extra"
                      : exchangeNetDiff < 0
                      ? "Shop Refunds to Customer"
                      : "Even Exchange (No Extra Payment)"
                    : "Total Refund / Credit Note Value"}
                </span>
                <span
                  className={`text-base font-bold font-mono ${
                    selectedExchangeVariant && exchangeNetDiff > 0
                      ? "text-amber-300"
                      : selectedExchangeVariant && exchangeNetDiff < 0
                      ? "text-emerald-300"
                      : "text-white"
                  }`}
                >
                  ₹{Math.abs(exchangeNetDiff).toLocaleString("en-IN")}
                </span>
              </div>
            </div>

            {comesOffDue > 0 && (
              <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
                ₹{comesOffDue.toLocaleString("en-IN")} is still unpaid on this bill, so it comes off what the customer owes
                {refundDue > 0 ? ` and ₹${refundDue.toLocaleString("en-IN")} is left to give back.` : ". Nothing is given back."}
              </p>
            )}

            <Button type="submit" className="w-full" disabled={selectedReturnLines.length === 0}>
              {selectedExchangeVariant
                ? exchangeNetDiff > 0
                  ? `Confirm Exchange & Collect ₹${exchangeNetDiff.toLocaleString("en-IN")} Extra`
                  : exchangeNetDiff < 0
                  ? `Confirm Exchange & Refund ₹${Math.abs(exchangeNetDiff).toLocaleString("en-IN")}`
                  : "Confirm Even Exchange (₹0)"
                : "Issue Credit Note & Restock"}
            </Button>
          </Form>
        )}
      </Dialog>

      <Dialog
        open={Boolean(payTarget)}
        onClose={() => setPayTarget(null)}
        title={`Receive payment — ${payTarget?.invoice_number ?? ""}`}
        subtitle={payTarget ? `${payTarget.customer_name} · ₹${Number(payTarget.due_amount).toLocaleString("en-IN")} due` : undefined}
      >
        <Form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!payTarget) return;
            const res = await receiveBillPaymentAction({
              customerId: payTarget.customer_id,
              invoiceId: payTarget.id,
              amount: Number(payAmount),
              mode: payMode,
            });
            if (!res.ok) {
              toast.error(res.error);
              return;
            }
            toast.success(`₹${Number(payAmount).toLocaleString("en-IN")} received on ${payTarget.invoice_number}.`);
            setPayTarget(null);
            router.refresh();
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="pay-amount">Amount (₹)</Label>
              <Input
                id="pay-amount"
                type="number"
                min={0.01}
                step="0.01"
                max={Number(payTarget?.due_amount ?? 0)}
                required
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="pay-mode">Paid by</Label>
              <Select id="pay-mode" value={payMode} onChange={(e) => setPayMode(e.target.value as typeof payMode)}>
                <option value="cash">Cash</option>
                <option value="upi">UPI</option>
                <option value="card">Card</option>
                <option value="bank_transfer">Bank Transfer</option>
              </Select>
            </div>
          </div>
          <Button type="submit" className="w-full">Save payment</Button>
        </Form>
      </Dialog>

      <RevisionHistoryDialog
        open={Boolean(historyTarget)}
        onClose={() => setHistoryTarget(null)}
        entityType="invoice"
        entityId={historyTarget?.id ?? null}
        title={`Edit History — ${historyTarget?.label ?? "Bill"}`}
        canRevert={Boolean(historyTarget?.canRevert)}
        mode="entity"
      />

      <RevisionHistoryDialog
        open={activityOpen}
        onClose={() => setActivityOpen(false)}
        entityType="invoice"
        title="All Bills — Change & Delete History"
        canRevert={false}
        mode="activity"
      />
    </div>
  );
}
