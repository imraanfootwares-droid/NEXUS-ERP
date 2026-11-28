export interface RenewalCountdown {
  status: "overdue" | "due_today" | "due_soon" | "ok" | "unset";
  daysLeft: number | null;
  label: string;
  shortLabel: string;
  tone: "danger" | "warning" | "success" | "neutral";
}

/**
 * Computes exact days remaining until a tenant's yearly renewal date (IST calendar day).
 * Safe against both ISO strings and Date objects.
 */
export function getRenewalCountdown(
  dueDateInput: string | Date | null | undefined,
  nowMs: number = Date.now()
): RenewalCountdown {
  if (!dueDateInput) {
    return {
      status: "unset",
      daysLeft: null,
      label: "No due date set",
      shortLabel: "Not set",
      tone: "neutral",
    };
  }

  const iso =
    dueDateInput instanceof Date
      ? dueDateInput.toISOString().slice(0, 10)
      : String(dueDateInput).slice(0, 10);

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) {
    return {
      status: "unset",
      daysLeft: null,
      label: "Invalid date",
      shortLabel: "Invalid",
      tone: "neutral",
    };
  }

  // Compare IST calendar dates (UTC+05:30)
  const istNow = new Date(nowMs + 5.5 * 60 * 60 * 1000);
  const todayUtcDay = Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate());
  const dueUtcDay = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  const daysLeft = Math.round((dueUtcDay - todayUtcDay) / (24 * 60 * 60 * 1000));

  if (daysLeft < 0) {
    const overdue = Math.abs(daysLeft);
    return {
      status: "overdue",
      daysLeft,
      label: `Overdue by ${overdue} day${overdue === 1 ? "" : "s"}`,
      shortLabel: `-${overdue}d overdue`,
      tone: "danger",
    };
  }
  if (daysLeft === 0) {
    return {
      status: "due_today",
      daysLeft: 0,
      label: "Due today",
      shortLabel: "Due today",
      tone: "danger",
    };
  }
  if (daysLeft <= 30) {
    return {
      status: "due_soon",
      daysLeft,
      label: `${daysLeft} day${daysLeft === 1 ? "" : "s"} left`,
      shortLabel: `${daysLeft}d left`,
      tone: "warning",
    };
  }
  return {
    status: "ok",
    daysLeft,
    label: `${daysLeft} days left`,
    shortLabel: `${daysLeft}d left`,
    tone: "success",
  };
}
