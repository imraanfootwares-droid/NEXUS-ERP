export type ShareableBillKind = "invoice" | "purchase";

/** Turns a saved phone number into the digits WhatsApp expects (India by default). */
export function toWhatsAppNumber(phone: string | null | undefined): string | null {
  const digits = (phone || "").replace(/\D/g, "");
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 11 && digits.startsWith("0")) return `91${digits.slice(1)}`;
  if (digits.length >= 11 && digits.length <= 15) return digits;
  return null;
}

const money = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

export function buildBillMessage(input: {
  kind: ShareableBillKind;
  shopName: string;
  partyName: string;
  billNumber: string;
  date: Date;
  total: number;
  paid: number;
  due: number;
  isReturn?: boolean;
  /** Secure link to the PDF. Absent inside the Windows app, where the file is attached instead. */
  link?: string | null;
}): string {
  const date = input.date.toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  const title =
    input.kind === "purchase" ? "Purchase bill" : input.isReturn ? "Return credit note" : "Your bill";
  const lines = [
    `Hello ${input.partyName},`,
    "",
    `*${title} ${input.billNumber}*`,
    `From: ${input.shopName}`,
    `Date: ${date}`,
    "",
    `Total: *${money(input.total)}*`,
  ];
  if (!input.isReturn) {
    lines.push(`Paid: ${money(input.paid)}`);
    if (input.due > 0) lines.push(`Balance: *${money(input.due)}*`);
  }
  if (input.link) lines.push("", "View / download the PDF:", input.link);
  lines.push("", "Thank you!");
  return lines.join("\n");
}
