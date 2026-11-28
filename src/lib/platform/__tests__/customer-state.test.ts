import { describe, expect, it } from "vitest";
import { evaluateLicense } from "@/lib/licensing/state-machine";
import { generateLicenseKeyPair } from "@/lib/licensing/crypto";
import { desktopLockAt, getCustomerState } from "@/lib/platform/customer-state";
import { buildLicensePayload, signTenantLicense, type LicenseTenant } from "@/lib/platform/license-signing";

const NOW = Date.parse("2026-11-28T06:00:00Z");
const DAY = 86_400_000;
const MACHINE = "a".repeat(64);

const tenant = (over: Partial<LicenseTenant> = {}): LicenseTenant => ({
  id: "11111111-2222-3333-4444-555555555555",
  name: "Test Shop",
  tier: "tier_2",
  status: "active",
  app_channel: "desktop",
  kyc_status: "approved",
  feature_overrides: null,
  max_users: 5,
  max_branches: 1,
  max_storage_mb: 250,
  amc_renewal_date: "2027-11-28",
  grace_until: null,
  yearly_renewal_price: 7500,
  access_blocked: false,
  access_block_message: null,
  access_block_amount: null,
  deleted_at: null,
  ...over,
});

const evaluate = (t: LicenseTenant, nowMs = NOW) => {
  const keys = generateLicenseKeyPair();
  const token = signTenantLicense(t, { machineId: MACHINE, contact: null }, keys.privateKeyPem);
  return evaluateLicense({ token, publicKeyPem: keys.publicKeyPem, machineId: MACHINE, nowMs, highestSeenMs: 0 });
};

describe("customer state shown to the Super Admin", () => {
  it("puts approval, archive and block ahead of billing", () => {
    expect(getCustomerState({ kyc_status: "pending", access_blocked: true }, NOW).key).toBe("kyc_pending");
    expect(getCustomerState({ deleted_at: "2026-01-01", kyc_status: "pending" }, NOW).key).toBe("archived");
    expect(getCustomerState({ status: "suspended" }, NOW).key).toBe("blocked");
    expect(getCustomerState({ access_blocked: true }, NOW).cannotUse).toBe(true);
  });

  it("keeps an overdue web customer working until blocked", () => {
    const state = getCustomerState({ app_channel: "web", amc_renewal_date: "2026-11-01" }, NOW);
    expect(state.key).toBe("overdue");
    expect(state.cannotUse).toBe(false);
  });

  it("locks an overdue Windows customer after two days unless given extra days", () => {
    const base = { app_channel: "desktop" as const, amc_renewal_date: "2026-11-27" };
    expect(getCustomerState(base, NOW).key).toBe("grace");
    expect(getCustomerState({ ...base, amc_renewal_date: "2026-11-01" }, NOW).key).toBe("locked_overdue");
    const extended = getCustomerState(
      { ...base, amc_renewal_date: "2026-11-01", grace_until: new Date(NOW + 3 * DAY).toISOString() },
      NOW
    );
    expect(extended.key).toBe("grace");
  });

  it("never lets extra days shorten the normal grace period", () => {
    const normal = desktopLockAt("2026-12-10", null)!;
    expect(desktopLockAt("2026-12-10", "2026-11-01T00:00:00Z")!.getTime()).toBe(normal.getTime());
  });
});

describe("Windows app license built from the customer panel", () => {
  it("carries plan, price and renewal date", () => {
    const result = evaluate(tenant());
    expect(result.locked).toBe(false);
    expect(result.tier).toBe("tier_2");
    expect(result.amountDue).toBe(7500);
  });

  it("locks when blocked, suspended, archived or moved to the web app", () => {
    for (const over of [
      { access_blocked: true },
      { status: "suspended" },
      { deleted_at: "2026-11-01" },
      { app_channel: "web" as const },
    ]) {
      const result = evaluate(tenant(over));
      expect(result.locked).toBe(true);
      expect(result.reason).toBe("manual_block");
    }
  });

  it("shows the Super Admin's block message and amount", () => {
    const payload = buildLicensePayload(
      tenant({ access_blocked: true, access_block_message: "Pay first", access_block_amount: 900 }),
      { machineId: MACHINE, contact: "Phone: 1", nowMs: NOW }
    );
    expect(payload.message).toBe("Pay first");
    expect(payload.amountDue).toBe(900);
    expect(payload.contact).toBe("Phone: 1");
  });

  it("agrees with the panel about when an unpaid PC locks", () => {
    const t = tenant({ amc_renewal_date: "2026-11-20" });
    const lockAt = desktopLockAt(t.amc_renewal_date, null)!.getTime();
    expect(evaluate(t, lockAt - 60_000).locked).toBe(false);
    expect(evaluate(t, lockAt + 60_000).reason).toBe("expired_unpaid");
  });

  it("unlocks again once extra days are granted", () => {
    const t = tenant({ amc_renewal_date: "2026-11-01", grace_until: new Date(NOW + 5 * DAY).toISOString() });
    const result = evaluate(t);
    expect(result.locked).toBe(false);
    expect(result.reason).toBe("custom_grace");
  });
});
