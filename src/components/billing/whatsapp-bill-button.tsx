"use client";

import React, { useEffect, useState } from "react";
import { Download, Loader2, MessageCircle, Pencil, Share2 } from "lucide-react";
import { toast } from "sonner";
import { getBillShareAction, type BillShareInfo } from "@/actions/bill-share";
import { Button, Dialog, Label, Textarea } from "@/components/ui/primitives";
import { WhatsAppPhoneInput } from "@/components/ui/whatsapp-phone-input";
import { toWhatsAppNumber, type ShareableBillKind } from "@/lib/billing/bill-message";
import { desktopWhatsApp, type SendBillOnWhatsApp } from "@/lib/desktop/whatsapp";

const billFileName = (billNumber: string) => `${billNumber.replace(/[^a-zA-Z0-9-_]+/g, "-")}.pdf`;
const chatLink = (number: string, message: string) => `https://wa.me/${number}?text=${encodeURIComponent(message)}`;

/** Windows app: puts the PDF on the clipboard and opens the customer's chat. */
async function sendFromThisPc(send: SendBillOnWhatsApp, info: BillShareInfo, phone: string, message: string, file?: File) {
  let pdf: Blob | undefined = file;
  if (!pdf) {
    const res = await fetch(info.pdfUrl);
    if (!res.ok) throw new Error("The bill PDF could not be made.");
    pdf = await res.blob();
  }
  const result = await send({
    phone,
    message,
    filename: billFileName(info.billNumber),
    data: new Uint8Array(await pdf.arrayBuffer()),
  });
  if (!result.ok) throw new Error(result.error || "WhatsApp could not be opened.");
  toast.success(
    result.copied
      ? `Opening ${info.partyName}'s chat. Press Ctrl+V to attach the bill, then Enter.`
      : `Opening ${info.partyName}'s chat. Drag the bill from the folder that opened into the chat.`,
    { duration: 12000 }
  );
}

/**
 * "Send bill" for a customer bill or a supplier purchase bill: one click opens the
 * saved number's WhatsApp chat with the bill ready. The popup is only needed when
 * there is no number yet, or to change the number or message first.
 */
export function WhatsAppBillButton({
  kind,
  billId,
  compact = false,
}: {
  kind: ShareableBillKind;
  billId: string;
  /** Smaller button for table rows. */
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);

  const sendNow = async () => {
    const desktop = desktopWhatsApp();
    // A browser only allows a new tab straight from the click, so it is opened first.
    const tab = desktop ? null : window.open("about:blank", "_blank");
    setSending(true);
    try {
      const res = await getBillShareAction(kind, billId);
      if (!res.ok) {
        tab?.close();
        toast.error(res.error);
        return;
      }
      const { info } = res;
      if (info.phone && desktop) {
        await sendFromThisPc(desktop, info, info.phone, info.message);
      } else if (info.phone && info.hasLink && tab) {
        tab.opener = null;
        tab.location.href = chatLink(info.phone, info.message);
        toast.success(`Opening ${info.partyName}'s chat. Press Send in WhatsApp.`);
      } else {
        tab?.close();
        setOpen(true);
      }
    } catch (err) {
      tab?.close();
      toast.error(err instanceof Error ? err.message : "Could not send the bill.");
      setOpen(true);
    } finally {
      setSending(false);
    }
  };

  const look = `inline-flex cursor-pointer items-center border border-emerald-300 bg-emerald-50 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:cursor-wait disabled:opacity-60 ${
    compact ? "px-2 py-1" : "min-h-[38px] px-3 py-2"
  }`;

  return (
    <>
      <span className="inline-flex">
        <button
          type="button"
          onClick={sendNow}
          disabled={sending}
          title="Send this bill to the saved WhatsApp number"
          aria-label="Send bill on WhatsApp"
          className={`${look} gap-1.5 ${compact ? "rounded-l-md" : "rounded-l-lg"}`}
        >
          {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <MessageCircle className="h-3.5 w-3.5" />}
          {compact ? "Send" : "Send on WhatsApp"}
        </button>
        <button
          type="button"
          onClick={() => setOpen(true)}
          title="Change the number or message before sending"
          aria-label="Change the number or message before sending"
          className={`${look} -ml-px ${compact ? "rounded-r-md" : "rounded-r-lg"}`}
        >
          <Pencil className="h-3 w-3" />
        </button>
      </span>
      {open ? <SendBillDialog kind={kind} billId={billId} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function SendBillDialog({ kind, billId, onClose }: { kind: ShareableBillKind; billId: string; onClose: () => void }) {
  const [info, setInfo] = useState<BillShareInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [phone, setPhone] = useState("");
  const [message, setMessage] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fileFailed, setFileFailed] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      const res = await getBillShareAction(kind, billId).catch(() => null);
      if (!active) return;
      if (!res || !res.ok) {
        setError(res && !res.ok ? res.error : "Could not reach the server. Check your connection.");
        return;
      }
      setInfo(res.info);
      setPhone(res.info.phone);
      setMessage(res.info.message);
      // Prepare the PDF now so the share button responds to the very next tap.
      try {
        const pdf = await fetch(res.info.pdfUrl);
        if (!pdf.ok) throw new Error("PDF failed");
        const blob = await pdf.blob();
        if (!active) return;
        setFile(new File([blob], billFileName(res.info.billNumber), { type: "application/pdf" }));
      } catch {
        if (active) setFileFailed(true);
      }
    })();
    return () => {
      active = false;
    };
  }, [kind, billId]);

  const number = toWhatsAppNumber(phone);
  const canShareFile =
    Boolean(file) && typeof navigator !== "undefined" && Boolean(navigator.canShare?.({ files: [file!] }));
  // Without a link, the chat is only useful once the file is ready to attach.
  const waitingForFile = Boolean(info && !info.hasLink && !file);

  const downloadFile = () => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    const a = document.createElement("a");
    a.href = url;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="Send bill on WhatsApp"
      subtitle={info ? `${info.billNumber} · ${info.partyName}` : undefined}
    >
      {error ? (
        <p className="rounded-lg bg-rose-50 px-3 py-2.5 text-xs text-rose-700">{error}</p>
      ) : !info ? (
        <p className="flex items-center justify-center gap-2 py-8 text-xs text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" /> Preparing the bill…
        </p>
      ) : (
        <div className="space-y-3 text-left">
          <div>
            <Label>WhatsApp number</Label>
            <WhatsAppPhoneInput value={phone} onChange={setPhone} />
            {!info.phone ? (
              <p className="mt-1 text-[11px] text-amber-700">No number is saved for {info.partyName}. Type it here.</p>
            ) : null}
          </div>
          <div>
            <Label>Message</Label>
            <Textarea rows={7} value={message} onChange={(e) => setMessage(e.target.value)} />
          </div>

          {number && !waitingForFile ? (
            <a
              href={chatLink(number, message)}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => {
                const desktop = desktopWhatsApp();
                if (desktop) {
                  e.preventDefault();
                  void sendFromThisPc(desktop, info, number, message, file ?? undefined).catch((err: Error) =>
                    toast.error(err.message)
                  );
                  return;
                }
                if (!info.hasLink) {
                  downloadFile();
                  toast.info("PDF saved. Attach it in the WhatsApp chat that opens.");
                }
              }}
              className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 text-[13px] font-semibold text-white hover:bg-emerald-700"
            >
              <MessageCircle className="h-4 w-4" />
              {info.hasLink ? "Open chat and send" : desktopWhatsApp() ? "Open chat with the bill" : "Save PDF and open chat"}
            </a>
          ) : (
            <p className="rounded-lg bg-slate-100 px-3 py-2.5 text-center text-xs text-slate-600">
              {!number ? "Enter a mobile number to open the chat." : "Preparing the PDF…"}
            </p>
          )}
          <p className="text-[11px] text-[#77777d]">
            {info.hasLink
              ? "The message includes a secure link to the PDF (works for 90 days). Press send inside WhatsApp."
              : desktopWhatsApp()
              ? "WhatsApp opens on this number. Press Ctrl+V to attach the bill, then Enter."
              : "WhatsApp opens on this number. Drag the saved PDF into the chat, then press send."}
          </p>

          <div className="flex flex-wrap gap-2 border-t border-[#f1f1f2] pt-3">
            {canShareFile ? (
              <Button
                type="button"
                variant="outline"
                className="flex-1"
                onClick={() => {
                  void navigator.share({ files: [file!], text: message, title: info.billNumber }).catch((e: Error) => {
                    if (e.name !== "AbortError") toast.error("Sharing did not work on this device.");
                  });
                }}
              >
                <Share2 className="h-4 w-4" /> Share the PDF file
              </Button>
            ) : null}
            <Button type="button" variant="outline" className="flex-1" disabled={!file} onClick={downloadFile}>
              <Download className="h-4 w-4" />
              {file ? "Download PDF" : fileFailed ? "PDF not available" : "Preparing PDF…"}
            </Button>
          </div>
          {canShareFile ? (
            <p className="text-[11px] text-[#77777d]">
              “Share the PDF file” attaches the document itself: choose WhatsApp, then pick the contact.
            </p>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}
