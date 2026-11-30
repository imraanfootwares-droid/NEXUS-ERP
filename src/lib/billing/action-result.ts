import { billErrorMessage } from "@/lib/billing/bill-math";

/**
 * Production builds hide the text of anything a server action throws, so the
 * screens call wrappers built on this and get the reason back as a normal answer.
 */
export type BillResult<T = unknown> = ({ ok: true } & T) | { ok: false; error: string };

export async function answer<T extends object>(
  work: () => Promise<T>,
  items: Array<Record<string, unknown>> = []
): Promise<BillResult<T>> {
  try {
    return { ok: true, ...(await work()) };
  } catch (err) {
    // Redirects and not-found are Next.js control flow, not billing errors.
    if (String((err as { digest?: unknown })?.digest ?? "").startsWith("NEXT_")) throw err;
    console.error("[billing]", err);
    return { ok: false, error: billErrorMessage(err, items) };
  }
}
