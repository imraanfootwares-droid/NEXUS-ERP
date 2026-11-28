/** The Windows app's "send this bill" helper (see desktop/whatsapp.cjs). */
export type SendBillOnWhatsApp = (bill: {
  phone: string;
  message: string;
  filename: string;
  data: Uint8Array;
}) => Promise<{ ok: boolean; copied?: boolean; error?: string }>;

/** Null in a normal browser and in older versions of the Windows app. */
export function desktopWhatsApp(): SendBillOnWhatsApp | null {
  if (typeof window === "undefined") return null;
  return (window as unknown as { nexusDesktop?: { sendBillOnWhatsApp?: SendBillOnWhatsApp } }).nexusDesktop?.sendBillOnWhatsApp ?? null;
}
