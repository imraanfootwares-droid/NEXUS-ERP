"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { Phone, Save } from "lucide-react";
import { toast } from "sonner";
import { updatePlatformSupportConfigAction } from "@/actions/platform";
import { Paged } from "@/components/ui/pagination";
import { Button, Form, Input, Label } from "@/components/ui/primitives";
import { StatusPill, TrayCard } from "@/components/ui/spark";
import type { PlatformSupportConfig } from "@/lib/platform/support-config";

export interface AccessHistoryRow {
  id: string;
  entity_type: string | null;
  action: string;
  subject_name: string | null;
  metadata?: { amount_due?: number | null } | null;
  created_at: string;
}

const inr = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

export function SupportSettings({
  supportConfig,
  history,
}: {
  supportConfig: PlatformSupportConfig;
  history: AccessHistoryRow[];
}) {
  const router = useRouter();
  const [supName, setSupName] = useState(supportConfig.support_name);
  const [supPhone, setSupPhone] = useState(supportConfig.support_phone);
  const [supWhatsapp, setSupWhatsapp] = useState(supportConfig.support_whatsapp);
  const [supEmail, setSupEmail] = useState(supportConfig.support_email);
  const [supUpi, setSupUpi] = useState(supportConfig.payment_upi);
  const [savingSup, setSavingSup] = useState(false);

  const saveSupportConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSup(true);
    try {
      await updatePlatformSupportConfigAction({
        support_name: supName,
        support_phone: supPhone,
        support_whatsapp: supWhatsapp,
        support_email: supEmail,
        payment_upi: supUpi,
      });
      toast.success("Saved. Customers see this on sign-in, lock and payment screens.");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save your contact details.");
    } finally {
      setSavingSup(false);
    }
  };

  return (
    <div className="space-y-3.5">
      {/* Super Admin Support Contact & Payment Details Configuration */}
      <TrayCard
        title="Super Admin Support Contact & Payment Details"
        hint="Displayed automatically on Login (Forgot Password), Payment Lock screens, and generated Desktop Renewal codes."
      >
        <Form onSubmit={saveSupportConfig} className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 lg:grid-cols-6">
          <div>
            <Label>Support Team Name</Label>
            <Input value={supName} onChange={(e) => setSupName(e.target.value)} placeholder="Nexus ERP Support" />
          </div>
          <div>
            <Label>Support Phone Number</Label>
            <Input value={supPhone} onChange={(e) => setSupPhone(e.target.value)} placeholder="+91 98765 43210" />
          </div>
          <div>
            <Label>WhatsApp Number</Label>
            <Input value={supWhatsapp} onChange={(e) => setSupWhatsapp(e.target.value)} placeholder="+91 98765 43210" />
          </div>
          <div>
            <Label>Support Email</Label>
            <Input type="email" value={supEmail} onChange={(e) => setSupEmail(e.target.value)} placeholder="support@nexuserp.in" />
          </div>
          <div>
            <Label>Payment UPI ID</Label>
            <Input value={supUpi} onChange={(e) => setSupUpi(e.target.value)} placeholder="nexuserp@upi" />
          </div>
          <div className="flex items-end">
            <Button type="submit" disabled={savingSup} className="w-full">
              {savingSup ? <Phone className="h-4 w-4 animate-pulse" /> : <Save className="h-4 w-4" />}
              {savingSup ? "Saving..." : "Save Contact"}
            </Button>
          </div>
        </Form>
      </TrayCard>

      <TrayCard title="Block & password history" bodyClassName="overflow-x-auto">
        <table className="w-full text-left">
          <thead className="border-b border-[#ececee]">
            <tr>
              <th className="px-4 py-2.5">Action</th>
              <th className="px-4 py-2.5">For</th>
              <th className="px-4 py-2.5">Amount</th>
              <th className="px-4 py-2.5 text-right">When</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#f1f1f2]">
            {history.length === 0 ? (
              <tr><td colSpan={4} className="py-8 text-center text-[#77777d]">No blocks yet.</td></tr>
            ) : (
              <Paged items={history} size={8}>{(pagedRows) => pagedRows.map((h) => {
                const isBlock = h.action === "platform.access_blocked";
                const isPwReset = h.action === "platform.password_reset";
                return (
                  <tr key={h.id}>
                    <td className="px-4 py-2.5">
                      <StatusPill tone={isBlock ? "danger" : isPwReset ? "neutral" : "success"}>
                        {isBlock ? "Blocked" : isPwReset ? "Password Override" : "Unblocked"}
                      </StatusPill>
                    </td>
                    <td className="px-4 py-2.5 font-medium text-[#171717]">{h.subject_name ?? (h.entity_type === "profile" ? "Deleted person" : "Deleted business")}</td>
                    <td className="px-4 py-2.5 font-mono">{h.metadata?.amount_due ? inr(Number(h.metadata.amount_due)) : "—"}</td>
                    <td className="px-4 py-2.5 text-right font-mono text-[11px] text-[#77777d]" suppressHydrationWarning>
                      {new Date(h.created_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })}
                    </td>
                  </tr>
                );
              })}</Paged>
            )}
          </tbody>
        </table>
      </TrayCard>
    </div>
  );
}
