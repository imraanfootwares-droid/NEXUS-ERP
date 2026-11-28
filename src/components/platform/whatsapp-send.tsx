"use client";

import React, { useState } from "react";
import { Copy, MessageCircle } from "lucide-react";
import { copyText } from "@/components/platform/copy-text";
import { Button, Label } from "@/components/ui/primitives";
import { WhatsAppPhoneInput } from "@/components/ui/whatsapp-phone-input";
import { toWhatsAppNumber } from "@/lib/billing/bill-message";

/** Sends sign-in details or a key to a customer: WhatsApp on their number, or copy. */
export function WhatsAppSend({ phone, message, what }: { phone?: string | null; message: string; what: string }) {
  const [number, setNumber] = useState(toWhatsAppNumber(phone) ?? "");
  const target = toWhatsAppNumber(number);
  return (
    <div className="space-y-2">
      <div>
        <Label>Their WhatsApp number</Label>
        <WhatsAppPhoneInput value={number} onChange={setNumber} />
      </div>
      <div className="flex flex-wrap gap-2">
        {target ? (
          <a
            href={`https://wa.me/${target}?text=${encodeURIComponent(message)}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-[13px] font-semibold text-white hover:bg-emerald-700"
          >
            <MessageCircle className="h-4 w-4" /> Send on WhatsApp
          </a>
        ) : (
          <span className="inline-flex min-h-[38px] flex-1 items-center justify-center rounded-lg bg-[#f1f1f2] px-3 text-xs text-[#77777d]">
            Enter a number to send on WhatsApp
          </span>
        )}
        <Button type="button" variant="outline" onClick={() => copyText(message, what)}>
          <Copy className="h-3.5 w-3.5" /> Copy
        </Button>
      </div>
    </div>
  );
}
