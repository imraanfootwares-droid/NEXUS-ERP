import type { FeatureKey, TierKey } from "@/lib/constants/saas";

export type LicenseStatusFlag = "active" | "blocked";

export interface LicensePayload {
  /** Schema version. */
  v: 1;
  /** Unique license identifier assigned by Super Admin. */
  licenseId: string;
  /** Display name of the licensed shop. */
  shopName: string;
  /** SHA-256 machine fingerprint (or "*" for first-activation provisioning). */
  machineId: string;
  /** Super Admin status switch. */
  status: LicenseStatusFlag;
  /** Plan tier controlled exclusively by Super Admin (tier_1..tier_4). */
  tier?: TierKey;
  /** Optional per-feature enable/disable overrides controlled by Super Admin. */
  featureOverrides?: Partial<Record<FeatureKey, boolean>> | null;
  /** Optional Super Admin caps. */
  maxUsers?: number;
  maxBranches?: number;
  maxStorageMb?: number;
  /** Billing due date (ISO string, e.g. "2026-12-01T23:59:59.000Z"). */
  dueDate: string;
  /** Bill amount due in INR. */
  amountDue: number;
  /** Currency code, defaults to INR. */
  currency: string;
  /** Days before dueDate to show upcoming bill reminder (default: 3). */
  reminderDays: number;
  /** Automatic grace days after dueDate before locking (default: 2). */
  autoGraceDays: number;
  /** Optional Super Admin granted custom grace expiry ISO timestamp. */
  customGraceUntil: string | null;
  /** Friendly custom message shown on reminder/lock screen. */
  message: string | null;
  /** Payment/support contact (phone, UPI, email). */
  contact: string | null;
  /** Timestamp when this signed payload was issued. */
  issuedAt: string;
  /** Optional short online lease expiry (null for pure offline licenses). */
  leaseExpiresAt: string | null;
  /** Unique anti-replay nonce for offline unlock/grace codes. */
  nonce: string;
}

export type LicenseState = "ACTIVE" | "REMINDER" | "GRACE" | "LOCKED";

export type LicenseReason =
  | "ok"
  | "upcoming_due"
  | "auto_grace"
  | "custom_grace"
  | "expired_unpaid"
  | "manual_block"
  | "clock_tampered"
  | "machine_mismatch"
  | "invalid_signature"
  | "no_license"
  | "lease_expired";

export interface LicenseEvaluation {
  state: LicenseState;
  reason: LicenseReason;
  locked: boolean;
  daysUntilDue: number | null;
  graceHoursLeft: number | null;
  amountDue: number;
  currency: string;
  dueDate: string | null;
  effectiveGraceUntil: string | null;
  shopName: string | null;
  licenseId: string | null;
  tier: TierKey;
  featureOverrides: Partial<Record<FeatureKey, boolean>> | null;
  maxUsers: number | null;
  maxBranches: number | null;
  maxStorageMb: number | null;
  message: string;
  contact: string | null;
  machineId: string;
  machineCode: string;
  lastSyncedAt: string | null;
}

export interface LocalLicenseStoreData {
  token: string | null;
  highestSeenMs: number;
  redeemedNonces: string[];
  lastSyncedAt: string | null;
  lastServerTimeMs: number | null;
  lockNotifiedAt: string | null;
}
