"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Loader2, MapPin, Phone, ShieldCheck, XCircle } from "lucide-react";
import { toast } from "sonner";
import { reviewTenantKycAction } from "@/actions/platform";
import { TIER_META, type TierKey } from "@/lib/constants/saas";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  Dialog,
  Form,
  Input,
  Label,
  Select,
  Textarea,
} from "@/components/ui/primitives";
import type { KycStatus } from "@/types/database";

export interface KycQueueItem {
  id: string;
  name: string;
  slug: string;
  vertical_key: string;
  tier: TierKey;
  kyc_status: KycStatus;
  app_channel?: "web" | "desktop";
  kyc_phone: string | null;
  kyc_gstin: string | null;
  kyc_address: string | null;
  kyc_submitted_at: string | null;
  kyc_rejection_reason: string | null;
  owner_name: string | null;
  owner_email: string | null;
}

function defaultNextYearDate(): string {
  const d = new Date();
  d.setFullYear(d.getFullYear() + 1);
  return d.toISOString().slice(0, 10);
}

/** Approve / Reject buttons for one sign-up, with their forms. Used wherever a waiting customer is shown. */
export function KycActions({ item }: { item: KycQueueItem }) {
  const router = useRouter();
  const [approveTarget, setApproveTarget] = useState<KycQueueItem | null>(null);
  const [approveTier, setApproveTier] = useState<TierKey>("tier_1");
  const [approvePrice, setApprovePrice] = useState("");
  const [approveDue, setApproveDue] = useState("");
  const [approvePassword, setApprovePassword] = useState("");

  const [rejectTarget, setRejectTarget] = useState<KycQueueItem | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [busy, setBusy] = useState(false);

  const openApprove = (item: KycQueueItem) => {
    setApproveTarget(item);
    setApproveTier(item.tier);
    setApprovePrice(String(TIER_META[item.tier].priceInr));
    setApproveDue(defaultNextYearDate());
    setApprovePassword("");
  };

  const handleApprove = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!approveTarget) return;
    if (approvePassword && approvePassword.length < 8) {
      toast.error("Password must be at least 8 characters, or leave it empty.");
      return;
    }
    setBusy(true);
    try {
      await reviewTenantKycAction({
        tenantId: approveTarget.id,
        decision: "approved",
        tier: approveTier,
        yearlyRenewalPrice: approvePrice.trim() !== "" ? Number(approvePrice) : null,
        amcRenewalDate: approveDue || null,
        ownerPassword: approvePassword || null,
      });
      toast.success(`KYC approved for ${approveTarget.name}! They can now use Nexus ERP.`);
      setApproveTarget(null);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not approve KYC.");
    } finally {
      setBusy(false);
    }
  };

  const handleReject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectTarget) return;
    setBusy(true);
    try {
      await reviewTenantKycAction({
        tenantId: rejectTarget.id,
        decision: "rejected",
        rejectionReason: rejectReason,
      });
      toast.success(`KYC rejected for ${rejectTarget.name}. Owner notified to update details.`);
      setRejectTarget(null);
      setRejectReason("");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not reject KYC.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="flex shrink-0 items-center gap-2">
        <Button size="sm" onClick={() => openApprove(item)}>
          <CheckCircle2 className="h-3.5 w-3.5" />
          Approve
        </Button>
        <Button
          size="sm"
          variant="danger"
          onClick={() => {
            setRejectTarget(item);
            setRejectReason(item.kyc_rejection_reason ?? "");
          }}
        >
          <XCircle className="h-3.5 w-3.5" />
          Reject
        </Button>
      </div>

      <Dialog
        open={Boolean(approveTarget)}
        onClose={() => !busy && setApproveTarget(null)}
        title={`Approve KYC — ${approveTarget?.name ?? ""}`}
        subtitle="Choose their plan, yearly price and renewal date. Approving activates them."
      >
        <Form onSubmit={handleApprove} className="space-y-3">
          <div>
            <Label>Starting Plan Tier</Label>
            <Select
              value={approveTier}
              onChange={(e) => {
                const t = e.target.value as TierKey;
                setApproveTier(t);
                setApprovePrice(String(TIER_META[t].priceInr));
              }}
            >
              {(Object.keys(TIER_META) as TierKey[]).map((tk) => (
                <option key={tk} value={tk}>
                  {TIER_META[tk].name}
                </option>
              ))}
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Custom Yearly Renewal Price (₹/yr)</Label>
              <Input
                type="number"
                min={0}
                step="1"
                value={approvePrice}
                onChange={(e) => setApprovePrice(e.target.value)}
                placeholder="e.g. 7500"
              />
            </div>
            <div>
              <Label>Renewal Due Date</Label>
              <Input
                type="date"
                value={approveDue}
                onChange={(e) => setApproveDue(e.target.value)}
              />
            </div>
          </div>
          <div>
            <Label>Give them a new password (optional)</Label>
            <Input
              value={approvePassword}
              onChange={(e) => setApprovePassword(e.target.value)}
              placeholder="Leave empty to keep the one they chose"
              autoComplete="off"
              className="font-mono"
            />
            {approvePassword ? (
              <p className="mt-1 text-[11px] text-slate-500">Share it with them. They will be asked to change it at sign-in.</p>
            ) : null}
          </div>
          <Button type="submit" className="w-full" disabled={busy}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
            {busy ? "Approving..." : "Approve KYC & Activate Workspace"}
          </Button>
        </Form>
      </Dialog>

      <Dialog
        open={Boolean(rejectTarget)}
        onClose={() => !busy && setRejectTarget(null)}
        title={`Reject KYC — ${rejectTarget?.name ?? ""}`}
        subtitle="The owner will see your note and can update and resubmit their details."
      >
        <Form onSubmit={handleReject} className="space-y-3">
          <div>
            <Label>Rejection Reason *</Label>
            <Textarea
              rows={3}
              required
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="e.g. Phone number unreachable or invalid GSTIN. Please verify and resubmit."
            />
          </div>
          <Button type="submit" variant="danger" className="w-full" disabled={busy}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <XCircle className="h-4 w-4" />}
            {busy ? "Rejecting..." : "Reject KYC"}
          </Button>
        </Form>
      </Dialog>
    </>
  );
}

/** The sign-up details to verify, with the actions. */
export function KycDetails({ item }: { item: KycQueueItem }) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="space-y-1 text-xs text-slate-600">
        <p>
          Owner: <strong>{item.owner_name ?? "—"}</strong> ({item.owner_email ?? "—"}) · Business type:{" "}
          <span className="capitalize">{item.vertical_key}</span>
        </p>
        <div className="flex flex-wrap items-center gap-3 text-[11px]">
          {item.kyc_phone ? (
            <span className="inline-flex items-center gap-1">
              <Phone className="h-3 w-3 text-slate-400" />
              <strong>{item.kyc_phone}</strong>
            </span>
          ) : null}
          {item.kyc_gstin ? (
            <span>
              GSTIN/ID: <code className="font-mono font-semibold text-slate-800">{item.kyc_gstin}</code>
            </span>
          ) : null}
          {item.kyc_address ? (
            <span className="inline-flex items-center gap-1">
              <MapPin className="h-3 w-3 text-slate-400" />
              {item.kyc_address}
            </span>
          ) : null}
          {item.kyc_status === "rejected" && item.kyc_rejection_reason ? (
            <span className="text-rose-700">You asked: {item.kyc_rejection_reason}</span>
          ) : null}
        </div>
      </div>
      <KycActions item={item} />
    </div>
  );
}

/** Shown on a customer's own page while they wait for approval. */
export function KycApprovalCard({ item }: { item: KycQueueItem }) {
  return (
    <Card className="border-amber-300 bg-amber-50/40">
      <CardHeader className="flex flex-row items-center gap-2">
        <ShieldCheck className="h-4 w-4 text-amber-700" />
        <div>
          <h3 className="text-sm font-semibold text-slate-900">Waiting for your approval</h3>
          <p className="text-[11px] text-slate-600">They cannot use Nexus ERP until you approve.</p>
        </div>
      </CardHeader>
      <CardContent>
        <KycDetails item={item} />
      </CardContent>
    </Card>
  );
}
