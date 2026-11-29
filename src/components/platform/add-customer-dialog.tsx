"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Globe, Loader2, Monitor, Plus } from "lucide-react";
import { toast } from "sonner";
import { createCustomerAction } from "@/actions/customer-control";
import { TierToggle, tierName } from "@/components/platform/tier-toggle";
import { WhatsAppSend } from "@/components/platform/whatsapp-send";
import { Alert, Button, Dialog, Form, Input, Label, Select } from "@/components/ui/primitives";
import { VERTICAL_PRESETS } from "@/lib/catalog/verticals";
import { INDIAN_STATES, TIER_META, type TierKey } from "@/lib/constants/saas";
import { APP_CHANNEL_LABEL, type AppChannel } from "@/lib/platform/customer-state";
import { signInMessage } from "@/lib/platform/share-messages";
import type { VerticalKey } from "@/types/database";

function nextYear(): string {
  const d = new Date(Date.now() + 5.5 * 3600 * 1000);
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d.toISOString().slice(0, 10);
}

const blank = () => ({
  appChannel: "web" as AppChannel,
  businessName: "",
  ownerName: "",
  phone: "",
  email: "",
  tier: "tier_1" as TierKey,
  yearlyPrice: "",
  dueDate: nextYear(),
  stateCode: "33",
  verticalKey: "footwear" as VerticalKey,
  password: "",
  gstin: "",
  customDomain: "",
});

export function AddCustomerDialog() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [form, setForm] = useState(blank);
  const [done, setDone] = useState<{ tenantId: string; password: string } | null>(null);
  const desktop = form.appChannel === "desktop";

  const set = <K extends keyof ReturnType<typeof blank>>(key: K, value: ReturnType<typeof blank>[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await createCustomerAction({
        ...form,
        yearlyPrice: form.yearlyPrice.trim() === "" ? null : Number(form.yearlyPrice),
        dueDate: form.dueDate || null,
      });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setDone({ tenantId: res.tenantId, password: res.password });
      toast.success(`${form.businessName} added.`);
      router.refresh();
    } catch {
      setError("Could not reach the server. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button
        onClick={() => {
          setForm(blank());
          setDone(null);
          setError("");
          setOpen(true);
        }}
      >
        <Plus className="h-4 w-4" />
        Add customer
      </Button>
      <Dialog
        open={open}
        onClose={() => !busy && setOpen(false)}
        title={done ? "Now send them their sign-in" : "Add customer"}
        subtitle={done ? form.businessName : "Creates their business and owner sign-in."}
        maxWidth="max-w-xl"
      >
        {done ? (
          <div className="space-y-3">
            <Alert variant="success" title="Customer added">
              <span className="mt-1 block font-mono text-xs">
                {form.email.trim().toLowerCase()} · {done.password}
              </span>
              <span className="mt-1 block text-xs">They choose their own password after the first sign-in.</span>
              {desktop ? (
                <span className="mt-1 block text-xs">
                  Also give them the Windows installer file. The shop PC needs internet for the first sign-in.
                </span>
              ) : null}
            </Alert>
            <WhatsAppSend
              phone={form.phone}
              what="Sign-in details"
              message={signInMessage({
                name: form.ownerName.trim(),
                login: form.email.trim().toLowerCase(),
                password: done.password,
                channel: form.appChannel,
                webAddress: window.location.origin,
              })}
            />
            <div className="flex gap-2">
              <Link
                href={`/platform/tenants/${done.tenantId}`}
                className="inline-flex min-h-[38px] flex-1 items-center justify-center rounded-lg bg-white text-[13px] font-semibold text-[#171717] shadow-[0_0_0_1px_rgba(0,0,0,.1)] hover:bg-[#f4f4f5]"
              >
                Open customer
              </Link>
              <Button className="flex-1" onClick={() => setOpen(false)}>
                Done
              </Button>
            </div>
          </div>
        ) : (
          <Form onSubmit={submit} className="space-y-3">
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Which app will they use?">
              {(["web", "desktop"] as const).map((c) => (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={form.appChannel === c}
                  onClick={() => set("appChannel", c)}
                  className={`flex cursor-pointer items-center gap-2 rounded-[11px] border p-3 text-left text-xs font-semibold ${
                    form.appChannel === c ? "border-[#171717] bg-[#171717] text-white" : "border-[#ececee] bg-white text-[#27272a]"
                  }`}
                >
                  {c === "web" ? <Globe className="h-4 w-4" /> : <Monitor className="h-4 w-4" />}
                  {APP_CHANNEL_LABEL[c]}
                </button>
              ))}
            </div>
            <p className="text-[11.5px] text-[#77777d]">
              {desktop
                ? "Their bills, stock and customers are saved on their own PC, with no phone access. On Tier 4 they can publish a capped online catalogue. You manage the plan from here."
                : "Their data is saved in your online database. They sign in from any phone or computer browser."}
            </p>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor="nc-business">Business name</Label>
                <Input id="nc-business" required value={form.businessName} onChange={(e) => set("businessName", e.target.value)} />
              </div>
              <div>
                <Label htmlFor="nc-owner">Owner name</Label>
                <Input id="nc-owner" required value={form.ownerName} onChange={(e) => set("ownerName", e.target.value)} />
              </div>
              <div>
                <Label htmlFor="nc-email">Email (their login)</Label>
                <Input id="nc-email" type="email" required value={form.email} onChange={(e) => set("email", e.target.value)} />
              </div>
              <div>
                <Label htmlFor="nc-phone">WhatsApp number</Label>
                <Input id="nc-phone" type="tel" inputMode="tel" value={form.phone} onChange={(e) => set("phone", e.target.value)} />
              </div>
            </div>

            <div>
              <Label>Plan · {tierName(form.tier)}</Label>
              <div>
                <TierToggle label="Plan" value={form.tier} onSelect={(t) => set("tier", t)} />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <Label htmlFor="nc-price">Yearly price (₹)</Label>
                <Input
                  id="nc-price"
                  type="number"
                  min={0}
                  inputMode="numeric"
                  value={form.yearlyPrice}
                  onChange={(e) => set("yearlyPrice", e.target.value)}
                  placeholder={String(TIER_META[form.tier].priceInr)}
                />
              </div>
              <div>
                <Label htmlFor="nc-due">Renewal date</Label>
                <Input id="nc-due" type="date" required={desktop} value={form.dueDate} onChange={(e) => set("dueDate", e.target.value)} />
              </div>
              <div>
                <Label htmlFor="nc-state">Shop state (for GST)</Label>
                <Select id="nc-state" value={form.stateCode} onChange={(e) => set("stateCode", e.target.value)}>
                  {Object.entries(INDIAN_STATES).map(([code, name]) => (
                    <option key={code} value={code}>
                      {code} — {name}
                    </option>
                  ))}
                </Select>
              </div>
            </div>

            <details className="rounded-lg border border-[#ececee] p-3">
              <summary className="cursor-pointer text-xs font-semibold text-[#27272a]">More options (not required)</summary>
              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <Label htmlFor="nc-type">Business type</Label>
                  <Select id="nc-type" value={form.verticalKey} onChange={(e) => set("verticalKey", e.target.value as VerticalKey)}>
                    {Object.values(VERTICAL_PRESETS).map((v) => (
                      <option key={v.key} value={v.key}>
                        {v.name}
                      </option>
                    ))}
                  </Select>
                </div>
                <div>
                  <Label htmlFor="nc-password">Password</Label>
                  <Input
                    id="nc-password"
                    value={form.password}
                    minLength={8}
                    autoComplete="off"
                    onChange={(e) => set("password", e.target.value)}
                    placeholder="Made for you if empty"
                    className="font-mono"
                  />
                </div>
                <div>
                  <Label htmlFor="nc-gstin">GSTIN</Label>
                  <Input
                    id="nc-gstin"
                    maxLength={15}
                    value={form.gstin}
                    onChange={(e) => {
                      const gstin = e.target.value.toUpperCase();
                      // The first two digits of a GST number are the shop's state.
                      const state = gstin.slice(0, 2);
                      setForm((prev) => ({ ...prev, gstin, stateCode: INDIAN_STATES[state] ? state : prev.stateCode }));
                    }}
                  />
                </div>
                {desktop ? null : (
                  <div>
                    <Label htmlFor="nc-domain">Own website domain</Label>
                    <Input id="nc-domain" value={form.customDomain} onChange={(e) => set("customDomain", e.target.value)} placeholder="shop.client.in" />
                  </div>
                )}
              </div>
            </details>

            {error ? <Alert variant="danger">{error}</Alert> : null}

            <Button type="submit" className="w-full" disabled={busy}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              Create customer
            </Button>
          </Form>
        )}
      </Dialog>
    </>
  );
}
