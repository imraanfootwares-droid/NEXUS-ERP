import { getRenewalCountdown } from "@/lib/platform/renewal-status";

export type AppChannel = "web" | "desktop";

export const APP_CHANNEL_LABEL: Record<AppChannel, string> = {
  web: "Web app",
  desktop: "Windows app",
};

/** Days after the renewal date before the Windows app locks itself. */
export const DESKTOP_AUTO_GRACE_DAYS = 2;

export type CustomerStateKey =
  | "archived"
  | "kyc_pending"
  | "kyc_rejected"
  | "blocked"
  | "locked_overdue"
  | "grace"
  | "overdue"
  | "due_soon"
  | "active";

export interface CustomerState {
  key: CustomerStateKey;
  label: string;
  tone: "success" | "warning" | "danger" | "neutral";
  /** One plain sentence telling the Super Admin what the customer experiences right now. */
  detail: string;
  /** True when the customer cannot use the product. */
  cannotUse: boolean;
}

export interface CustomerStateInput {
  app_channel?: AppChannel | null;
  status?: string | null;
  kyc_status?: string | null;
  access_blocked?: boolean | null;
  deleted_at?: string | Date | null;
  amc_renewal_date?: string | null;
  grace_until?: string | Date | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** End of the renewal day in India, which is when a bill is considered due. */
export function dueDateEndIso(dueDate: string): string {
  return new Date(`${dueDate.slice(0, 10)}T23:59:59+05:30`).toISOString();
}

/** When the Windows app will lock for an unpaid renewal, including any extra days granted. */
export function desktopLockAt(
  dueDate: string | null | undefined,
  graceUntil: string | Date | null | undefined
): Date | null {
  if (!dueDate) return null;
  const auto = Date.parse(dueDateEndIso(dueDate)) + DESKTOP_AUTO_GRACE_DAYS * DAY_MS;
  if (!Number.isFinite(auto)) return null;
  const custom = graceUntil ? new Date(graceUntil).getTime() : NaN;
  return new Date(Number.isFinite(custom) && custom > auto ? custom : auto);
}

/**
 * The single answer to "can this customer use the product right now, and why not?".
 * Used by the Super Admin list and control panel so both always agree.
 */
export function getCustomerState(c: CustomerStateInput, nowMs: number = Date.now()): CustomerState {
  const desktop = c.app_channel === "desktop";
  if (c.deleted_at) {
    return { key: "archived", label: "Archived", tone: "neutral", cannotUse: true, detail: "Logins are paused. All data is kept and can be restored." };
  }
  if (c.kyc_status === "pending") {
    return { key: "kyc_pending", label: "Needs approval", tone: "warning", cannotUse: true, detail: "Signed up and waiting for you to approve their business details." };
  }
  if (c.kyc_status === "rejected") {
    return { key: "kyc_rejected", label: "Rejected", tone: "danger", cannotUse: true, detail: "You asked them to correct their details. They can resubmit." };
  }
  if (c.access_blocked || c.status === "suspended") {
    return { key: "blocked", label: "Blocked", tone: "danger", cannotUse: true, detail: "You have paused this customer. They see a payment screen until you unblock." };
  }

  const countdown = getRenewalCountdown(c.amc_renewal_date, nowMs);
  if (countdown.status === "overdue") {
    if (desktop) {
      const lockAt = desktopLockAt(c.amc_renewal_date, c.grace_until);
      if (lockAt && nowMs > lockAt.getTime()) {
        return { key: "locked_overdue", label: "Locked (unpaid)", tone: "danger", cannotUse: true, detail: "The Windows app locked itself because the renewal is unpaid. Record a payment or give extra days." };
      }
      return { key: "grace", label: "Grace period", tone: "warning", cannotUse: false, detail: `Unpaid. The Windows app locks on ${formatDay(lockAt)}.` };
    }
    return { key: "overdue", label: "Overdue", tone: "danger", cannotUse: false, detail: "Renewal is overdue. The web app stays open until you press Block." };
  }
  if (countdown.status === "due_today" || countdown.status === "due_soon") {
    return { key: "due_soon", label: "Due soon", tone: "warning", cannotUse: false, detail: countdown.label + " for renewal." };
  }
  return { key: "active", label: "Active", tone: "success", cannotUse: false, detail: "Working normally." };
}

export function formatDay(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" });
}
