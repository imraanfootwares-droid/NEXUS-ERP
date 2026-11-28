import { verifyLicenseToken } from "@/lib/licensing/crypto";
import { formatMachineCode } from "@/lib/licensing/machine-id";
import type { LicenseEvaluation, LicensePayload } from "@/lib/licensing/types";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
/** Allow up to 5 minutes of minor OS clock drift before flagging rollback tampering. */
const CLOCK_ROLLBACK_TOLERANCE_MS = 5 * 60 * 1000;

export interface EvaluateLicenseInput {
  token: string | null;
  publicKeyPem: string;
  machineId: string;
  nowMs: number;
  highestSeenMs: number;
  lastSyncedAt?: string | null;
}

function baseEvaluation(
  machineId: string,
  lastSyncedAt: string | null,
  overrides: Partial<LicenseEvaluation>
): LicenseEvaluation {
  return {
    state: "LOCKED",
    reason: "no_license",
    locked: true,
    daysUntilDue: null,
    graceHoursLeft: null,
    amountDue: 0,
    currency: "INR",
    dueDate: null,
    effectiveGraceUntil: null,
    shopName: null,
    licenseId: null,
    tier: "tier_1",
    featureOverrides: null,
    maxUsers: null,
    maxBranches: null,
    maxStorageMb: null,
    message: "Activation required. Please contact the administrator to activate your desktop license.",
    contact: null,
    machineId,
    machineCode: formatMachineCode(machineId),
    lastSyncedAt,
    ...overrides,
  };
}

/**
 * Pure, deterministic license evaluation implementing:
 *  - 3 days before dueDate  -> REMINDER (friendly upcoming bill notice)
 *  - dueDate to +2 days     -> GRACE (2-day automatic grace period)
 *  - Super Admin customGraceUntil -> GRACE (extended grace)
 *  - After grace or blocked -> LOCKED (hard lock, zero data deletion)
 *  - Backward clock jump    -> LOCKED (clock_tampered)
 */
export function evaluateLicense(input: EvaluateLicenseInput): LicenseEvaluation {
  const { token, publicKeyPem, machineId, nowMs, highestSeenMs, lastSyncedAt = null } = input;

  if (!token) {
    return baseEvaluation(machineId, lastSyncedAt, {
      state: "LOCKED",
      reason: "no_license",
      locked: true,
    });
  }

  const payload: LicensePayload | null = verifyLicenseToken(token, publicKeyPem);
  if (!payload) {
    return baseEvaluation(machineId, lastSyncedAt, {
      state: "LOCKED",
      reason: "invalid_signature",
      locked: true,
      message: "License signature could not be verified. Please contact the administrator for a valid license code.",
    });
  }

  // 1. Hardware binding check (allows wildcard "*" or full hash or short NX-XXXX code)
  const shortCode = formatMachineCode(machineId);
  const machineOk =
    payload.machineId === "*" ||
    payload.machineId === machineId ||
    payload.machineId.toUpperCase() === shortCode;

  if (!machineOk) {
    return baseEvaluation(machineId, lastSyncedAt, {
      state: "LOCKED",
      reason: "machine_mismatch",
      locked: true,
      shopName: payload.shopName,
      licenseId: payload.licenseId,
      amountDue: payload.amountDue,
      currency: payload.currency || "INR",
      dueDate: payload.dueDate,
      contact: payload.contact,
      message: "This license is bound to a different computer. Ask the administrator to reset your machine binding.",
    });
  }

  // 2. Manual Super Admin block takes precedence over everything
  if (payload.status === "blocked") {
    return baseEvaluation(machineId, lastSyncedAt, {
      state: "LOCKED",
      reason: "manual_block",
      locked: true,
      shopName: payload.shopName,
      licenseId: payload.licenseId,
      amountDue: payload.amountDue,
      currency: payload.currency || "INR",
      dueDate: payload.dueDate,
      contact: payload.contact,
      message:
        payload.message ||
        "Your access has been paused by the administrator due to pending payment. Locking does not delete your data.",
    });
  }

  // 3. Monotonic clock-rollback check (prevents turning Windows clock backward)
  if (highestSeenMs > 0 && nowMs < highestSeenMs - CLOCK_ROLLBACK_TOLERANCE_MS) {
    return baseEvaluation(machineId, lastSyncedAt, {
      state: "LOCKED",
      reason: "clock_tampered",
      locked: true,
      shopName: payload.shopName,
      licenseId: payload.licenseId,
      amountDue: payload.amountDue,
      currency: payload.currency || "INR",
      dueDate: payload.dueDate,
      contact: payload.contact,
      message:
        "System clock change detected. Please restore the correct Windows date & time and refresh online, or enter an unlock code from the administrator.",
    });
  }

  // 4. Optional short online-lease expiry (prevents unplugging Wi-Fi to dodge a remote block)
  if (payload.leaseExpiresAt) {
    const leaseMs = Date.parse(payload.leaseExpiresAt);
    if (Number.isFinite(leaseMs) && nowMs > leaseMs) {
      return baseEvaluation(machineId, lastSyncedAt, {
        state: "LOCKED",
        reason: "lease_expired",
        locked: true,
        shopName: payload.shopName,
        licenseId: payload.licenseId,
        amountDue: payload.amountDue,
        currency: payload.currency || "INR",
        dueDate: payload.dueDate,
        contact: payload.contact,
        message:
          "Offline verification period ended. Connect to the internet and click Refresh Status, or enter an offline unlock code from the administrator.",
      });
    }
  }

  const dueMs = Date.parse(payload.dueDate);
  if (!Number.isFinite(dueMs)) {
    return baseEvaluation(machineId, lastSyncedAt, {
      state: "LOCKED",
      reason: "invalid_signature",
      locked: true,
      message: "License due date is invalid. Contact the administrator.",
    });
  }

  const reminderDays = Number.isFinite(payload.reminderDays) ? payload.reminderDays : 3;
  const autoGraceDays = Number.isFinite(payload.autoGraceDays) ? payload.autoGraceDays : 2;
  const tierMeta = {
    tier: payload.tier ?? ("tier_1" as const),
    featureOverrides: payload.featureOverrides ?? null,
    maxUsers: typeof payload.maxUsers === "number" ? payload.maxUsers : null,
    maxBranches: typeof payload.maxBranches === "number" ? payload.maxBranches : null,
    maxStorageMb: typeof payload.maxStorageMb === "number" ? payload.maxStorageMb : null,
  };

  const autoGraceEndMs = dueMs + autoGraceDays * DAY_MS;
  const customGraceEndMs = payload.customGraceUntil ? Date.parse(payload.customGraceUntil) : NaN;
  const effectiveGraceEndMs =
    Number.isFinite(customGraceEndMs) && customGraceEndMs > autoGraceEndMs
      ? customGraceEndMs
      : autoGraceEndMs;

  const isCustomGrace =
    Number.isFinite(customGraceEndMs) && customGraceEndMs > autoGraceEndMs && nowMs > autoGraceEndMs;

  const reminderStartMs = dueMs - reminderDays * DAY_MS;
  const daysUntilDue = Math.ceil((dueMs - nowMs) / DAY_MS);

  // 5. Active (more than 3 days before due date)
  if (nowMs < reminderStartMs) {
    return baseEvaluation(machineId, lastSyncedAt, {
      ...tierMeta,
      state: "ACTIVE",
      reason: "ok",
      locked: false,
      daysUntilDue,
      graceHoursLeft: null,
      amountDue: payload.amountDue,
      currency: payload.currency || "INR",
      dueDate: payload.dueDate,
      effectiveGraceUntil: new Date(effectiveGraceEndMs).toISOString(),
      shopName: payload.shopName,
      licenseId: payload.licenseId,
      contact: payload.contact,
      message: "License is active.",
    });
  }

  // 6. Upcoming bill reminder (within 3 days before due date)
  if (nowMs <= dueMs) {
    return baseEvaluation(machineId, lastSyncedAt, {
      ...tierMeta,
      state: "REMINDER",
      reason: "upcoming_due",
      locked: false,
      daysUntilDue: Math.max(0, daysUntilDue),
      graceHoursLeft: null,
      amountDue: payload.amountDue,
      currency: payload.currency || "INR",
      dueDate: payload.dueDate,
      effectiveGraceUntil: new Date(effectiveGraceEndMs).toISOString(),
      shopName: payload.shopName,
      licenseId: payload.licenseId,
      contact: payload.contact,
      message:
        payload.message ||
        `Upcoming bill of ₹${payload.amountDue.toLocaleString("en-IN")} is due on ${new Date(dueMs).toLocaleDateString("en-IN")}. Please pay on time to avoid interruption.`,
    });
  }

  // 7. Grace period (2 days automatic after due date, OR Super Admin granted custom grace)
  if (nowMs <= effectiveGraceEndMs) {
    const graceHoursLeft = Math.max(1, Math.ceil((effectiveGraceEndMs - nowMs) / HOUR_MS));
    return baseEvaluation(machineId, lastSyncedAt, {
      ...tierMeta,
      state: "GRACE",
      reason: isCustomGrace ? "custom_grace" : "auto_grace",
      locked: false,
      daysUntilDue: Math.floor((dueMs - nowMs) / DAY_MS),
      graceHoursLeft,
      amountDue: payload.amountDue,
      currency: payload.currency || "INR",
      dueDate: payload.dueDate,
      effectiveGraceUntil: new Date(effectiveGraceEndMs).toISOString(),
      shopName: payload.shopName,
      licenseId: payload.licenseId,
      contact: payload.contact,
      message: isCustomGrace
        ? `Extended grace period granted by administrator (${graceHoursLeft}h remaining). Please pay ₹${payload.amountDue.toLocaleString("en-IN")} to keep access active.`
        : `Payment of ₹${payload.amountDue.toLocaleString("en-IN")} is overdue. Grace period ends in ${graceHoursLeft}h, after which the app will lock.`,
    });
  }

  // 8. Past grace period -> Hard Lock (zero data deleted)
  return baseEvaluation(machineId, lastSyncedAt, {
    ...tierMeta,
    state: "LOCKED",
    reason: "expired_unpaid",
    locked: true,
    daysUntilDue: Math.floor((dueMs - nowMs) / DAY_MS),
    graceHoursLeft: 0,
    amountDue: payload.amountDue,
    currency: payload.currency || "INR",
    dueDate: payload.dueDate,
    effectiveGraceUntil: new Date(effectiveGraceEndMs).toISOString(),
    shopName: payload.shopName,
    licenseId: payload.licenseId,
    contact: payload.contact,
    message:
      payload.message ||
      `Your payment of ₹${payload.amountDue.toLocaleString("en-IN")} is overdue and the 2-day grace period has ended. Please pay or contact the administrator for an unlock/grace code. Your data is 100% safe.`,
  });
}
