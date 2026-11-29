"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import {
  Archive,
  CheckCircle2,
  Globe,
  IndianRupee,
  KeyRound,
  Loader2,
  Lock,
  LockOpen,
  Monitor,
  RotateCcw,
} from "lucide-react";
import { toast } from "sonner";
import {
  allowNewPcAction,
  blockCustomerAction,
  createActivationKeyAction,
  grantExtraDaysAction,
  recordCustomerPaymentAction,
  saveRenewalAction,
  setBillLimitAction,
  setAppChannelAction,
  setCustomerPlanAction,
  type ControlResult,
} from "@/actions/customer-control";
import {
  deleteTenantWorkspaceAction,
  markTenantUnpaidAction,
  restoreTenantWorkspaceAction,
} from "@/actions/platform";
import { PeopleAccessList, type Person } from "@/components/platform/people-access";
import { TierChangeDialog, TierToggle, shortTier, tierName } from "@/components/platform/tier-toggle";
import { WhatsAppSend } from "@/components/platform/whatsapp-send";
import { Alert, Button, Dialog, Form, Input, Label, Select, Textarea } from "@/components/ui/primitives";
import { StatTray, StatusPill, TrayCard } from "@/components/ui/spark";
import { TIER_DEFAULT_FEATURES, TIER_META, type TierKey } from "@/lib/constants/saas";
import {
  APP_CHANNEL_LABEL,
  desktopLockAt,
  formatDay,
  getCustomerState,
  type AppChannel,
} from "@/lib/platform/customer-state";
import { activationKeyMessage } from "@/lib/platform/share-messages";
import { getRenewalCountdown } from "@/lib/platform/renewal-status";
import type { TenantRow } from "@/types/database";
import { BILL_WARNING_AT, type BillUsage } from "@/lib/billing/bill-limit";

export interface ControlPanelPayment {
  id: string;
  amount: number;
  payment_mode: string;
  payment_status: string;
  reference_no: string | null;
  notes: string | null;
  next_due_date: string | null;
  paid_at: string;
}

type PayMode = "upi" | "bank_transfer" | "cash" | "card" | "other";

const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

const DEFAULT_BLOCK_MESSAGE =
  "Your access is paused because of a pending payment. Please clear the bill to continue.";

function todayIso(): string {
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

/** Adds months to the later of today and the current date, so renewals never start in the past. */
function extendDate(current: string, months: number): string {
  const today = todayIso();
  const base = current && current > today ? current : today;
  const [y, m, d] = base.split("-").map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

const chip =
  "inline-flex h-8 cursor-pointer items-center rounded-lg bg-white px-2.5 text-xs font-medium text-[#27272a] shadow-[0_0_0_1px_rgba(0,0,0,.1)] transition-colors hover:bg-[#f4f4f5] disabled:cursor-not-allowed disabled:opacity-50";

export function CustomerControlPanel({
  tenant,
  users,
  payments,
  signingReady,
  billUsage = null,
  onOpenFeatures,
}: {
  tenant: TenantRow;
  users: Person[];
  payments: ControlPanelPayment[];
  /** False until the web host has the license signing key. */
  signingReady: boolean;
  /** Web app: bills used and allowed this financial year. */
  billUsage?: BillUsage | null;
  onOpenFeatures?: () => void;
}) {
  const router = useRouter();
  const channel: AppChannel = tenant.app_channel ?? "web";
  const desktop = channel === "desktop";
  const savedDue = tenant.amc_renewal_date ? String(tenant.amc_renewal_date).slice(0, 10) : "";
  const savedPrice =
    tenant.yearly_renewal_price === null || tenant.yearly_renewal_price === undefined
      ? ""
      : String(Number(tenant.yearly_renewal_price));
  const price = savedPrice === "" ? TIER_META[tenant.tier].priceInr : Number(savedPrice);
  const state = getCustomerState(tenant);
  const countdown = getRenewalCountdown(savedDue || null);
  const lockAt = desktop ? desktopLockAt(savedDue, tenant.grace_until) : null;
  const blocked = Boolean(tenant.access_blocked || tenant.status === "suspended");
  const approved = !tenant.kyc_status || tenant.kyc_status === "approved";
  const liveUsers = users.filter((u) => !u.deleted_at);
  const ownerPhone = liveUsers.find((u) => u.role === "owner")?.phone || tenant.kyc_phone;

  const [busy, setBusy] = useState<string | null>(null);
  const [planTo, setPlanTo] = useState<TierKey | null>(null);
  const [due, setDue] = useState(savedDue);
  const [priceInput, setPriceInput] = useState(savedPrice);
  const [notes, setNotes] = useState(tenant.renewal_notes ?? "");
  const [extraDays, setExtraDays] = useState("7");
  const savedBillLimit = tenant.max_bills_per_year === null || tenant.max_bills_per_year === undefined ? "" : String(tenant.max_bills_per_year);
  const [billLimit, setBillLimit] = useState(savedBillLimit);
  const planBills = TIER_META[tenant.tier].maxBillsPerYear;

  const [blockOpen, setBlockOpen] = useState(false);
  const [blockMessage, setBlockMessage] = useState(DEFAULT_BLOCK_MESSAGE);
  const [blockAmount, setBlockAmount] = useState("");

  const [payOpen, setPayOpen] = useState(false);
  const [payAmount, setPayAmount] = useState("");
  const [payMode, setPayMode] = useState<PayMode>("upi");
  const [payStatus, setPayStatus] = useState<"paid" | "partial">("paid");
  const [payRef, setPayRef] = useState("");
  const [payNotes, setPayNotes] = useState("");
  const [payNextDue, setPayNextDue] = useState("");
  const [payUnblock, setPayUnblock] = useState(true);

  const [channelTarget, setChannelTarget] = useState<AppChannel | null>(null);
  const [newPcOpen, setNewPcOpen] = useState(false);
  const [machineCode, setMachineCode] = useState(tenant.desktop_machine_code ?? "");
  const [activationKey, setActivationKey] = useState<string | null>(null);

  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveConfirm, setArchiveConfirm] = useState("");

  const renewalDirty = due !== savedDue || priceInput !== savedPrice || notes !== (tenant.renewal_notes ?? "");

  /** Runs one change, shows the result and reloads the panel with the saved values. */
  const run = async <T extends object>(
    key: string,
    action: () => Promise<ControlResult<T>>,
    success: string
  ): Promise<({ ok: true } & T) | null> => {
    setBusy(key);
    try {
      const res = await action();
      if (!res.ok) {
        toast.error(res.error);
        return null;
      }
      toast.success(success);
      router.refresh();
      return res;
    } catch {
      toast.error("Could not reach the server. Please try again.");
      return null;
    } finally {
      setBusy(null);
    }
  };

  const spinner = (key: string, icon: React.ReactNode) =>
    busy === key ? <Loader2 className="h-4 w-4 animate-spin" /> : icon;

  const openPayment = () => {
    setPayAmount(String(price));
    setPayMode("upi");
    setPayStatus("paid");
    setPayRef("");
    setPayNotes("");
    setPayNextDue(extendDate(savedDue, 12));
    setPayUnblock(true);
    setPayOpen(true);
  };

  const daysValue =
    countdown.daysLeft === null ? "—" : countdown.daysLeft < 0 ? Math.abs(countdown.daysLeft) : countdown.daysLeft;
  const daysUnit =
    countdown.daysLeft === null ? "" : countdown.daysLeft < 0 ? "days overdue" : countdown.daysLeft === 1 ? "day left" : "days left";

  return (
    <div className="space-y-3.5">
      {/* At a glance */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTray
          label="Right now"
          value={<StatusPill tone={state.tone}>{state.label}</StatusPill>}
          footnote={state.detail}
        />
        <StatTray
          label="Renewal countdown"
          value={<span suppressHydrationWarning>{daysValue}</span>}
          unit={daysUnit}
          footnote={savedDue ? `Due ${formatDay(savedDue)}` : "No renewal date set"}
        />
        <StatTray
          label="Yearly price"
          value={inr(price)}
          footnote={
            tenant.payment_status === "paid"
              ? `Paid${tenant.last_paid_at ? ` on ${formatDay(tenant.last_paid_at)}` : ""}`
              : tenant.payment_status === "partial"
                ? "Partly paid"
                : "Not paid yet"
          }
        />
        <StatTray
          label={desktop ? "Windows PC" : "Last sign-in"}
          value={
            <span suppressHydrationWarning>
              {desktop
                ? tenant.desktop_last_seen_at
                  ? formatDay(tenant.desktop_last_seen_at)
                  : "Not linked"
                : formatDay(
                    liveUsers
                      .map((u) => u.last_login_at)
                      .filter((v): v is string => Boolean(v))
                      .sort()
                      .pop()
                  )}
            </span>
          }
          footnote={desktop ? "Last time the PC checked in" : `${liveUsers.length} people`}
        />
      </div>

      {tenant.deleted_at ? (
        <Alert variant="warning" title="This customer is archived">
          Logins are paused and all data is kept.
          <Button
            size="sm"
            className="ml-3"
            disabled={busy !== null}
            onClick={async () => {
              setBusy("restore");
              try {
                await restoreTenantWorkspaceAction(tenant.id);
                toast.success("Customer restored.");
                router.refresh();
              } catch {
                toast.error("Could not restore.");
              } finally {
                setBusy(null);
              }
            }}
          >
            {spinner("restore", <RotateCcw className="h-3.5 w-3.5" />)} Restore
          </Button>
        </Alert>
      ) : null}

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {/* Access */}
        <TrayCard title="Access" bodyClassName="space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-[#171717]">{blocked ? "Blocked" : "Allowed"}</p>
              <p className="text-xs text-[#77777d]">
                {blocked
                  ? tenant.access_block_message || "They cannot use the product until you unblock."
                  : "Pause the whole business with one button. No data is deleted."}
              </p>
            </div>
            {blocked ? (
              <Button
                disabled={busy !== null}
                onClick={() =>
                  void run(
                    "unblock",
                    () => blockCustomerAction({ tenantId: tenant.id, blocked: false }),
                    desktop && lockAt && lockAt.getTime() < Date.now()
                      ? "Unblocked. The PC stays locked for the unpaid renewal: record a payment or give extra days."
                      : "Unblocked."
                  )
                }
              >
                {spinner("unblock", <LockOpen className="h-4 w-4" />)} Unblock
              </Button>
            ) : (
              <Button
                variant="danger"
                disabled={busy !== null}
                onClick={() => {
                  setBlockAmount(String(price));
                  setBlockOpen(true);
                }}
              >
                <Lock className="h-4 w-4" /> Block
              </Button>
            )}
          </div>
          {desktop ? (
            <p className="rounded-lg bg-[#f4f4f5] px-3 py-2 text-[11.5px] text-[#55555b]">
              The Windows app picks up changes within 30 minutes while online, or immediately when the shop presses
              “Check again”. A PC kept offline follows its last key until the renewal date passes.
            </p>
          ) : null}
          {!tenant.deleted_at ? (
            <button
              type="button"
              onClick={() => {
                setArchiveConfirm("");
                setArchiveOpen(true);
              }}
              className="inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] font-medium text-[#77777d] hover:text-rose-700"
            >
              <Archive className="h-3.5 w-3.5" /> Archive this customer
            </button>
          ) : null}
        </TrayCard>

        {/* Plan */}
        <TrayCard
          title="Plan"
          action={
            onOpenFeatures ? (
              <button type="button" onClick={onOpenFeatures} className="cursor-pointer text-[11.5px] font-medium text-[#55555b] underline-offset-2 hover:underline">
                Fine-tune features
              </button>
            ) : null
          }
          bodyClassName="space-y-3 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-[#171717]">{tierName(tenant.tier)}</p>
              <p className="font-mono text-[11px] text-[#77777d]">
                {inr(TIER_META[tenant.tier].priceInr)} · {TIER_DEFAULT_FEATURES[tenant.tier].length} modules
              </p>
            </div>
            <TierToggle label={`Plan for ${tenant.name}`} value={tenant.tier} disabled={busy !== null} onSelect={setPlanTo} />
          </div>
          <p className="text-[11.5px] text-[#77777d]">
            Press T1–T4 to change the plan. You see what changes before it is saved.
          </p>
        </TrayCard>

        {/* People */}
        <div className="lg:col-span-2">
          <TrayCard title={`People & sign-in (${liveUsers.length})`} bodyClassName="px-4 py-1">
            <PeopleAccessList tenant={tenant} people={users} />
          </TrayCard>
        </div>

        {/* Bill limit (web app only) */}
        {desktop ? null : (
          <div className="lg:col-span-2">
            <TrayCard title="Bills this financial year" bodyClassName="space-y-3 p-4">
              {billUsage ? (
                <>
                  <p className="text-sm text-[#171717]">
                    <strong>{billUsage.used.toLocaleString("en-IN")}</strong> of{" "}
                    <strong>{billUsage.limit.toLocaleString("en-IN")}</strong> used
                    {billUsage.used >= billUsage.limit ? (
                      <span className="ml-2 font-semibold text-rose-700">Limit reached: new bills are stopped</span>
                    ) : null}
                  </p>
                  <div className="h-2 overflow-hidden rounded-full bg-[#f1f1f2]" aria-hidden="true">
                    <div
                      className={`h-full ${billUsage.used >= billUsage.limit ? "bg-rose-600" : billUsage.used >= billUsage.limit * BILL_WARNING_AT ? "bg-amber-500" : "bg-[#171717]"}`}
                      style={{ width: `${billUsage.limit > 0 ? Math.min(100, (billUsage.used / billUsage.limit) * 100) : 100}%` }}
                    />
                  </div>
                </>
              ) : null}
              <div className="flex flex-wrap gap-1.5">
                {[-1000, -500, 500, 1000].map((step) => (
                  <button
                    key={step}
                    type="button"
                    className={chip}
                    disabled={busy !== null}
                    onClick={() =>
                      setBillLimit(String(Math.max(0, (billLimit.trim() === "" ? planBills : Number(billLimit)) + step)))
                    }
                  >
                    {step > 0 ? "+" : "−"}
                    {Math.abs(step).toLocaleString("en-IN")}
                  </button>
                ))}
                <button type="button" className={chip} disabled={busy !== null || billLimit === ""} onClick={() => setBillLimit("")}>
                  Use plan number
                </button>
              </div>
              {billUsage && billLimit.trim() !== "" && Number(billLimit) <= billUsage.used ? (
                <p className="text-xs font-medium text-rose-700">
                  This is not above the bills already made, so new bills stop as soon as you save.
                </p>
              ) : null}
              <div className="flex flex-wrap items-end gap-2">
                <div>
                  <Label htmlFor="cc-bills">Custom limit for this customer</Label>
                  <Input
                    id="cc-bills"
                    type="number"
                    min={0}
                    inputMode="numeric"
                    value={billLimit}
                    onChange={(e) => setBillLimit(e.target.value)}
                    placeholder={`Plan: ${planBills.toLocaleString("en-IN")}`}
                    className="!w-48"
                  />
                </div>
                <Button
                  disabled={busy !== null || billLimit.trim() === savedBillLimit}
                  onClick={() =>
                    void run(
                      "bills",
                      () => setBillLimitAction(tenant.id, billLimit.trim() === "" ? null : Number(billLimit)),
                      "Bill limit saved."
                    )
                  }
                >
                  {spinner("bills", <CheckCircle2 className="h-4 w-4" />)} Save limit
                </Button>
              </div>
              <p className="text-[11.5px] text-[#77777d]">
                Leave empty to use the plan&apos;s number ({planBills.toLocaleString("en-IN")} on {tierName(tenant.tier)}).
                The count restarts on 1 April. Returns and held bills are not counted.
              </p>
            </TrayCard>
          </div>
        )}

        {/* Renewal */}
        <TrayCard title="Renewal date & days" bodyClassName="space-y-3 p-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="cc-due">Renewal due date</Label>
              <Input id="cc-due" type="date" value={due} onChange={(e) => setDue(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="cc-price">Yearly price (₹)</Label>
              <Input
                id="cc-price"
                type="number"
                min={0}
                inputMode="numeric"
                value={priceInput}
                onChange={(e) => setPriceInput(e.target.value)}
                placeholder={`Plan price ${TIER_META[tenant.tier].priceInr}`}
              />
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button type="button" className={chip} onClick={() => setDue(extendDate(due, 1))}>+1 month</button>
            <button type="button" className={chip} onClick={() => setDue(extendDate(due, 6))}>+6 months</button>
            <button type="button" className={chip} onClick={() => setDue(extendDate(due, 12))}>+1 year</button>
          </div>
          <div>
            <Label htmlFor="cc-notes">Private note</Label>
            <Input id="cc-notes" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Only you can see this" />
          </div>
          <Button
            className="w-full"
            disabled={busy !== null || !renewalDirty}
            onClick={() =>
              void run(
                "renewal",
                () =>
                  saveRenewalAction({
                    tenantId: tenant.id,
                    dueDate: due || null,
                    yearlyPrice: priceInput.trim() === "" ? null : Number(priceInput),
                    notes,
                  }),
                "Renewal saved."
              )
            }
          >
            {spinner("renewal", <CheckCircle2 className="h-4 w-4" />)} Save renewal
          </Button>

          {desktop ? (
            <div className="space-y-2 border-t border-[#f1f1f2] pt-3">
              <p className="text-xs text-[#55555b]" suppressHydrationWarning>
                {lockAt ? (
                  <>The Windows app locks on <strong className="text-[#171717]">{formatDay(lockAt)}</strong> if unpaid
                    {tenant.grace_until ? " (includes your extra days)" : " (2 days after the due date)"}.</>
                ) : (
                  "Set a renewal date to control when the Windows app locks."
                )}
              </p>
              <div className="flex flex-wrap items-center gap-1.5">
                <Input
                  type="number"
                  min={1}
                  max={365}
                  aria-label="Extra days"
                  value={extraDays}
                  onChange={(e) => setExtraDays(e.target.value)}
                  className="!w-20"
                />
                <button
                  type="button"
                  className={chip}
                  disabled={busy !== null || !savedDue || !(Number(extraDays) >= 1)}
                  onClick={() =>
                    void run(
                      "extra",
                      () => grantExtraDaysAction(tenant.id, Math.round(Number(extraDays))),
                      `Gave ${Math.round(Number(extraDays))} extra days.`
                    )
                  }
                >
                  {busy === "extra" ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : null}
                  Give extra days
                </button>
                {tenant.grace_until ? (
                  <button
                    type="button"
                    className={chip}
                    disabled={busy !== null}
                    onClick={() => void run("extra", () => grantExtraDaysAction(tenant.id, 0), "Extra days removed.")}
                  >
                    Remove extra days
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
        </TrayCard>

        {/* Payments */}
        <TrayCard
          title={`Payments (${payments.length})`}
          action={
            <Button size="sm" onClick={openPayment}>
              <IndianRupee className="h-3.5 w-3.5" /> Record payment
            </Button>
          }
          bodyClassName="space-y-2 p-4"
        >
          {payments.length === 0 ? (
            <p className="text-xs text-[#77777d]">No payments recorded yet.</p>
          ) : (
            <ul className="divide-y divide-[#f1f1f2]">
              {payments.slice(0, 6).map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-3 py-2 text-xs">
                  <span className="min-w-0">
                    <span className="block font-medium text-[#171717]" suppressHydrationWarning>{formatDay(p.paid_at)}</span>
                    <span className="block truncate text-[11px] text-[#77777d]">
                      {p.payment_mode.replace("_", " ").toUpperCase()}
                      {p.reference_no ? ` · ${p.reference_no}` : ""}
                      {p.next_due_date ? ` · next due ${formatDay(p.next_due_date)}` : ""}
                      {p.notes ? ` · ${p.notes}` : ""}
                    </span>
                  </span>
                  <span className={`shrink-0 font-mono font-semibold ${p.payment_status === "paid" ? "text-emerald-700" : "text-amber-700"}`}>
                    {inr(p.amount)}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {tenant.payment_status === "paid" ? (
            <button
              type="button"
              disabled={busy !== null}
              onClick={async () => {
                setBusy("unpaid");
                try {
                  await markTenantUnpaidAction(tenant.id);
                  toast.success("Marked as unpaid.");
                  router.refresh();
                } catch {
                  toast.error("Could not update.");
                } finally {
                  setBusy(null);
                }
              }}
              className="cursor-pointer text-[11.5px] font-medium text-[#77777d] underline-offset-2 hover:underline"
            >
              Mark as unpaid for the new cycle
            </button>
          ) : null}
        </TrayCard>

        {/* App type */}
        <div className="lg:col-span-2">
        <TrayCard title="Which app they use" bodyClassName="space-y-3 p-4">
          <div role="radiogroup" aria-label="App type" className="grid grid-cols-2 gap-2">
            {(["web", "desktop"] as const).map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={channel === c}
                disabled={busy !== null}
                onClick={() => c !== channel && setChannelTarget(c)}
                className={`flex cursor-pointer items-center gap-2 rounded-[11px] border p-3 text-left text-xs font-semibold transition-colors ${
                  channel === c ? "border-[#171717] bg-[#171717] text-white" : "border-[#ececee] bg-white text-[#27272a] hover:border-[#d4d4d8]"
                }`}
              >
                {c === "web" ? <Globe className="h-4 w-4" /> : <Monitor className="h-4 w-4" />}
                {APP_CHANNEL_LABEL[c]}
              </button>
            ))}
          </div>

          {desktop ? (
            <div className="space-y-3">
              <p className="text-[11.5px] text-[#77777d]">Their bills, stock and customers are saved on their own PC, with no phone access. Set the online catalogue cap under “Usage & limits”.</p>
              {!signingReady ? (
                <Alert variant="warning" title="Activation is not set up on this server">
                  Add <code>NEXUS_LICENSE_PRIVATE_KEY</code> to your web hosting settings. Until then Windows apps
                  cannot unlock.
                </Alert>
              ) : null}
              <dl className="grid grid-cols-2 gap-2 rounded-lg bg-[#fafafa] p-3 text-xs">
                <div>
                  <dt className="text-[#77777d]">PC code</dt>
                  <dd className="break-all font-mono font-medium text-[#171717]">{tenant.desktop_machine_code || "Not linked yet"}</dd>
                </div>
                <div>
                  <dt className="text-[#77777d]">App version</dt>
                  <dd className="font-mono font-medium text-[#171717]">{tenant.desktop_app_version || "—"}</dd>
                </div>
              </dl>
              {tenant.desktop_machine_code ? (
                <button type="button" className={chip} onClick={() => setNewPcOpen(true)}>
                  Allow a new PC
                </button>
              ) : (
                <p className="text-[11.5px] text-[#77777d]">
                  The PC links itself when the owner signs in on the Windows app.
                </p>
              )}
              <details className="rounded-lg border border-[#ececee] p-3">
                <summary className="cursor-pointer text-xs font-semibold text-[#27272a]">Shop has no internet? Create an activation key</summary>
                <div className="mt-3 space-y-2">
                  <Label htmlFor="cc-machine">PC code from their activation screen</Label>
                  <Input
                    id="cc-machine"
                    value={machineCode}
                    onChange={(e) => setMachineCode(e.target.value.toUpperCase())}
                    placeholder="NX-XXXX-XXXX-XXXX"
                    className="font-mono"
                  />
                  <Button
                    className="w-full"
                    disabled={busy !== null || !machineCode.trim() || !approved}
                    onClick={async () => {
                      setActivationKey(null);
                      const res = await run<{ key: string }>(
                        "key",
                        () => createActivationKeyAction(tenant.id, machineCode),
                        "Activation key ready."
                      );
                      if (res) setActivationKey(res.key);
                    }}
                  >
                    {spinner("key", <KeyRound className="h-4 w-4" />)} Create activation key
                  </Button>
                  <p className="text-[11px] text-[#77777d]">
                    The key carries their plan, renewal date, extra days and block status as saved right now.
                  </p>
                  {activationKey ? (
                    <div className="space-y-2 rounded-lg bg-emerald-50 p-2.5">
                      <pre className="max-h-28 overflow-auto whitespace-pre-wrap break-all rounded bg-white p-2 font-mono text-[10.5px]">{activationKey}</pre>
                      <WhatsAppSend phone={ownerPhone} what="Activation key" message={activationKeyMessage(tenant.name, activationKey)} />
                    </div>
                  ) : null}
                </div>
              </details>
            </div>
          ) : (
            <p className="text-[11.5px] text-[#77777d]">
              Their data is saved in your online database, and they sign in from any browser. Switch to Windows app if they
              should work on a shop PC.
            </p>
          )}
        </TrayCard>
        </div>
      </div>

      {planTo ? (
        <TierChangeDialog
          busy={busy === "plan"}
          change={{
            who: `${tenant.name} (whole business)`,
            from: tenant.tier,
            to: planTo,
            features: tenant.feature_overrides,
            isPlan: true,
            planTier: tenant.tier,
          }}
          onCancel={() => setPlanTo(null)}
          onConfirm={async () => {
            const res = await run("plan", () => setCustomerPlanAction(tenant.id, planTo), `Plan changed to ${shortTier(planTo)}.`);
            if (res) setPlanTo(null);
          }}
        />
      ) : null}

      {/* Block dialog */}
      <Dialog open={blockOpen} onClose={() => busy === null && setBlockOpen(false)} title={`Block ${tenant.name}?`} subtitle="They see this message until you unblock. No data is deleted.">
        <Form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const res = await run(
              "block",
              () =>
                blockCustomerAction({
                  tenantId: tenant.id,
                  blocked: true,
                  message: blockMessage,
                  amountDue: blockAmount.trim() === "" ? null : Number(blockAmount),
                }),
              "Blocked."
            );
            if (res) setBlockOpen(false);
          }}
        >
          <div>
            <Label>Message they will see</Label>
            <Textarea rows={3} maxLength={500} value={blockMessage} onChange={(e) => setBlockMessage(e.target.value)} />
          </div>
          <div>
            <Label>Amount to pay (₹, optional)</Label>
            <Input type="number" min={0} value={blockAmount} onChange={(e) => setBlockAmount(e.target.value)} />
          </div>
          <Button type="submit" variant="danger" className="w-full" disabled={busy !== null}>
            {spinner("block", <Lock className="h-4 w-4" />)} Block now
          </Button>
        </Form>
      </Dialog>

      {/* Payment dialog */}
      <Dialog open={payOpen} onClose={() => busy === null && setPayOpen(false)} title="Record payment" subtitle={tenant.name}>
        <Form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const res = await run(
              "pay",
              () =>
                recordCustomerPaymentAction({
                  tenantId: tenant.id,
                  amount: Number(payAmount),
                  paymentMode: payMode,
                  paymentStatus: payStatus,
                  referenceNo: payRef || null,
                  notes: payNotes || null,
                  nextDueDate: payNextDue || null,
                  unblockIfBlocked: payUnblock,
                }),
              "Payment recorded."
            );
            if (res) {
              if (payNextDue) setDue(payNextDue);
              setPayOpen(false);
            }
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Amount (₹)</Label>
              <Input type="number" min={0} required value={payAmount} onChange={(e) => setPayAmount(e.target.value)} />
            </div>
            <div>
              <Label>Paid by</Label>
              <Select value={payMode} onChange={(e) => setPayMode(e.target.value as PayMode)}>
                <option value="upi">UPI</option>
                <option value="bank_transfer">Bank transfer</option>
                <option value="cash">Cash</option>
                <option value="card">Card</option>
                <option value="other">Other</option>
              </Select>
            </div>
            <div>
              <Label>Full or part?</Label>
              <Select
                value={payStatus}
                onChange={(e) => {
                  const next = e.target.value as "paid" | "partial";
                  setPayStatus(next);
                  // A part payment keeps the current due date unless you choose another.
                  setPayNextDue(next === "paid" ? extendDate(savedDue, 12) : "");
                }}
              >
                <option value="paid">Full payment</option>
                <option value="partial">Part payment</option>
              </Select>
            </div>
            <div>
              <Label>New due date</Label>
              <Input type="date" value={payNextDue} onChange={(e) => setPayNextDue(e.target.value)} />
            </div>
          </div>
          <div>
            <Label>Reference / UTR (optional)</Label>
            <Input value={payRef} onChange={(e) => setPayRef(e.target.value)} />
          </div>
          <div>
            <Label>Note (optional)</Label>
            <Input value={payNotes} onChange={(e) => setPayNotes(e.target.value)} />
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-xs text-[#27272a]">
            <input type="checkbox" checked={payUnblock} onChange={(e) => setPayUnblock(e.target.checked)} />
            Unblock them if they are blocked
          </label>
          <Button type="submit" className="w-full" disabled={busy !== null}>
            {spinner("pay", <IndianRupee className="h-4 w-4" />)} Save payment
          </Button>
        </Form>
      </Dialog>

      {/* App type confirmation */}
      <Dialog open={Boolean(channelTarget)} onClose={() => busy === null && setChannelTarget(null)} title={channelTarget ? `Switch to ${APP_CHANNEL_LABEL[channelTarget]}?` : ""} subtitle={tenant.name}>
        <div className="space-y-3">
          <p className="text-xs leading-relaxed text-[#55555b]">
            {channelTarget === "desktop"
              ? "They will no longer use the web app. The owner signs in on the Windows app with the same email and password. Bills and stock already on the web are not copied to the PC automatically."
              : "The Windows app will lock the next time it checks in, and they will use the web app. Bills and stock saved on the PC are not copied to the web automatically."}
          </p>
          <Button
            className="w-full"
            disabled={busy !== null}
            onClick={async () => {
              const target = channelTarget!;
              const res = await run("channel", () => setAppChannelAction(tenant.id, target), `Now on the ${APP_CHANNEL_LABEL[target]}.`);
              if (res) setChannelTarget(null);
            }}
          >
            {spinner("channel", <CheckCircle2 className="h-4 w-4" />)} Yes, switch
          </Button>
        </div>
      </Dialog>

      {/* New PC confirmation */}
      <Dialog open={newPcOpen} onClose={() => busy === null && setNewPcOpen(false)} title="Allow a new PC?" subtitle={tenant.name}>
        <div className="space-y-3">
          <p className="text-xs leading-relaxed text-[#55555b]">
            The current PC is unlinked and locks the next time it is online. The owner can then sign in on the new PC and
            restore their backup there.
          </p>
          <Button
            className="w-full"
            disabled={busy !== null}
            onClick={async () => {
              const res = await run("newpc", () => allowNewPcAction(tenant.id), "A new PC can now be linked.");
              if (res) {
                setMachineCode("");
                setActivationKey(null);
                setNewPcOpen(false);
              }
            }}
          >
            {spinner("newpc", <Monitor className="h-4 w-4" />)} Unlink current PC
          </Button>
        </div>
      </Dialog>

      {/* Archive confirmation */}
      <Dialog open={archiveOpen} onClose={() => busy === null && setArchiveOpen(false)} title="Archive this customer?" subtitle={`${tenant.name} (/${tenant.slug})`}>
        <Form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy("archive");
            try {
              await deleteTenantWorkspaceAction(tenant.id, archiveConfirm);
              toast.success("Archived. Restore it any time.");
              setArchiveOpen(false);
              router.refresh();
            } catch {
              toast.error("Could not archive. Check the text you typed.");
            } finally {
              setBusy(null);
            }
          }}
        >
          <Alert variant="warning" title="Nothing is deleted">
            Logins stop and the customer moves to Archived. Bills, stock and customers stay safe.
          </Alert>
          <div>
            <Label>Type <code className="font-mono font-bold">{tenant.slug}</code> to confirm</Label>
            <Input value={archiveConfirm} onChange={(e) => setArchiveConfirm(e.target.value)} className="font-mono" required />
          </div>
          <Button
            type="submit"
            variant="danger"
            className="w-full"
            disabled={busy !== null || archiveConfirm.trim().toLowerCase() !== tenant.slug.toLowerCase()}
          >
            {spinner("archive", <Archive className="h-4 w-4" />)} Archive
          </Button>
        </Form>
      </Dialog>
    </div>
  );
}
