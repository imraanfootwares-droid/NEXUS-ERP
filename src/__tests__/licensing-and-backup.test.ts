import { describe, expect, it } from "vitest";
import {
  generateLicenseKeyPair,
  signLicensePayload,
  signPasswordOverridePayload,
  verifyLicenseToken,
  verifyPasswordOverrideToken,
} from "@/lib/licensing/crypto";
import { formatSupportContactSummary } from "@/lib/platform/support-config";
import { evaluateLicense } from "@/lib/licensing/state-machine";
import type { LicensePayload } from "@/lib/licensing/types";
import { decryptBackupBundle, encryptBackupBundle, type DesktopBackupBundle } from "@/lib/backups/desktop-backup";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("Desktop Licensing Engine (Offline + Online)", () => {
  const keys = generateLicenseKeyPair();
  const machineId = "a1b2c3d4e5f6789012345678901234567890abcdef1234567890abcdef123456";
  const dueDate = "2026-12-10T23:59:59.000Z";
  const dueMs = Date.parse(dueDate);

  function makePayload(overrides: Partial<LicensePayload> = {}): LicensePayload {
    return {
      v: 1,
      licenseId: "LIC-TEST-01",
      shopName: "Test Footwear",
      machineId,
      status: "active",
      dueDate,
      amountDue: 1499,
      currency: "INR",
      reminderDays: 3,
      autoGraceDays: 2,
      customGraceUntil: null,
      message: null,
      contact: "+91-9876543210",
      issuedAt: "2026-11-10T00:00:00.000Z",
      leaseExpiresAt: null,
      nonce: "nonce-1",
      ...overrides,
    };
  }

  it("returns ACTIVE more than 3 days before due date", () => {
    const token = signLicensePayload(makePayload(), keys.privateKeyPem);
    const res = evaluateLicense({
      token,
      publicKeyPem: keys.publicKeyPem,
      machineId,
      nowMs: dueMs - 5 * DAY_MS,
      highestSeenMs: dueMs - 6 * DAY_MS,
    });
    expect(res.state).toBe("ACTIVE");
    expect(res.locked).toBe(false);
  });

  it("shows REMINDER within 3 days before due date", () => {
    const token = signLicensePayload(makePayload(), keys.privateKeyPem);
    const res = evaluateLicense({
      token,
      publicKeyPem: keys.publicKeyPem,
      machineId,
      nowMs: dueMs - 2 * DAY_MS,
      highestSeenMs: dueMs - 3 * DAY_MS,
    });
    expect(res.state).toBe("REMINDER");
    expect(res.reason).toBe("upcoming_due");
    expect(res.locked).toBe(false);
    expect(res.amountDue).toBe(1499);
  });

  it("allows 2-day automatic GRACE period after due date", () => {
    const token = signLicensePayload(makePayload(), keys.privateKeyPem);
    const res = evaluateLicense({
      token,
      publicKeyPem: keys.publicKeyPem,
      machineId,
      nowMs: dueMs + 1.5 * DAY_MS,
      highestSeenMs: dueMs + 1 * DAY_MS,
    });
    expect(res.state).toBe("GRACE");
    expect(res.reason).toBe("auto_grace");
    expect(res.locked).toBe(false);
    expect(res.graceHoursLeft).toBeGreaterThan(0);
  });

  it("auto-LOCKs after the 2-day grace period ends", () => {
    const token = signLicensePayload(makePayload(), keys.privateKeyPem);
    const res = evaluateLicense({
      token,
      publicKeyPem: keys.publicKeyPem,
      machineId,
      nowMs: dueMs + 2.1 * DAY_MS,
      highestSeenMs: dueMs + 2 * DAY_MS,
    });
    expect(res.state).toBe("LOCKED");
    expect(res.reason).toBe("expired_unpaid");
    expect(res.locked).toBe(true);
  });

  it("unlocks during Super Admin custom grace period and re-locks after it ends", () => {
    const customUntil = new Date(dueMs + 7 * DAY_MS).toISOString();
    const token = signLicensePayload(makePayload({ customGraceUntil: customUntil }), keys.privateKeyPem);

    const duringGrace = evaluateLicense({
      token,
      publicKeyPem: keys.publicKeyPem,
      machineId,
      nowMs: dueMs + 5 * DAY_MS,
      highestSeenMs: dueMs + 4 * DAY_MS,
    });
    expect(duringGrace.state).toBe("GRACE");
    expect(duringGrace.reason).toBe("custom_grace");
    expect(duringGrace.locked).toBe(false);

    const afterGrace = evaluateLicense({
      token,
      publicKeyPem: keys.publicKeyPem,
      machineId,
      nowMs: dueMs + 7.2 * DAY_MS,
      highestSeenMs: dueMs + 7 * DAY_MS,
    });
    expect(afterGrace.state).toBe("LOCKED");
    expect(afterGrace.locked).toBe(true);
  });

  it("immediately LOCKs when Super Admin manually blocks", () => {
    const token = signLicensePayload(makePayload({ status: "blocked" }), keys.privateKeyPem);
    const res = evaluateLicense({
      token,
      publicKeyPem: keys.publicKeyPem,
      machineId,
      nowMs: dueMs - 10 * DAY_MS,
      highestSeenMs: dueMs - 11 * DAY_MS,
    });
    expect(res.state).toBe("LOCKED");
    expect(res.reason).toBe("manual_block");
    expect(res.locked).toBe(true);
  });

  it("detects Windows clock rollback tampering and LOCKs", () => {
    const token = signLicensePayload(makePayload(), keys.privateKeyPem);
    const res = evaluateLicense({
      token,
      publicKeyPem: keys.publicKeyPem,
      machineId,
      nowMs: dueMs - 5 * DAY_MS,
      highestSeenMs: dueMs + 3 * DAY_MS, // user set PC clock back 8 days
    });
    expect(res.state).toBe("LOCKED");
    expect(res.reason).toBe("clock_tampered");
    expect(res.locked).toBe(true);
  });

  it("rejects forged/edited license tokens and wrong machine IDs", () => {
    const token = signLicensePayload(makePayload(), keys.privateKeyPem);
    const tampered = `${token.slice(0, -4)}AAAA`;
    expect(verifyLicenseToken(tampered, keys.publicKeyPem)).toBeNull();

    const wrongPc = evaluateLicense({
      token,
      publicKeyPem: keys.publicKeyPem,
      machineId: "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
      nowMs: dueMs - 5 * DAY_MS,
      highestSeenMs: 0,
    });
    expect(wrongPc.state).toBe("LOCKED");
    expect(wrongPc.reason).toBe("machine_mismatch");
  });
});

describe("Encrypted Desktop Backup Archive (.nexusbackup)", () => {
  it("encrypts and decrypts a full shop snapshot + assets losslessly", () => {
    const bundle: DesktopBackupBundle = {
      version: 1,
      createdAt: "2026-11-28T00:00:00.000Z",
      machineId: "test-machine-1",
      tables: {
        tenants: [{ id: "t-1", name: "Royal Footwear" }],
        invoices: [{ id: "inv-1", total: 2499 }],
      },
      assets: [
        { kind: "public", key: "public/t-1/branding/logo.webp", dataBase64: Buffer.from("fake-webp").toString("base64") },
      ],
    };

    const secret = "super-secret-backup-key-32-chars!!";
    const encrypted = encryptBackupBundle(bundle, secret);
    expect(encrypted.subarray(0, 6).toString("ascii")).toBe("NXBK01");

    const decrypted = decryptBackupBundle(encrypted, secret);
    expect(decrypted).toEqual(bundle);

    // Tampering with encrypted bytes must fail AES-GCM auth tag
    const corrupted = Buffer.from(encrypted);
    corrupted[corrupted.length - 1] ^= 0xff;
    expect(() => decryptBackupBundle(corrupted, secret)).toThrow();
  });
});

describe("Super Admin Offline Password Override (NXPW1) & Support Contact", () => {
  const keys = generateLicenseKeyPair();

  it("signs and verifies a 1-time password override token and rejects tampering", () => {
    const token = signPasswordOverridePayload(
      {
        v: 1,
        machineId: "NX-1234-5678-9ABC",
        targetIdentifier: "owner@shop.in",
        issuedAt: "2026-11-28T00:00:00.000Z",
        expiresAt: "2026-11-29T00:00:00.000Z",
        nonce: "pw-nonce-1",
      },
      keys.privateKeyPem
    );

    expect(token.startsWith("NXPW1.")).toBe(true);
    const verified = verifyPasswordOverrideToken(token, keys.publicKeyPem);
    expect(verified).not.toBeNull();
    expect(verified?.machineId).toBe("NX-1234-5678-9ABC");
    expect(verified?.targetIdentifier).toBe("owner@shop.in");

    // Forged signature or wrong key must fail
    const tampered = `${token.slice(0, -4)}ZZZZ`;
    expect(verifyPasswordOverrideToken(tampered, keys.publicKeyPem)).toBeNull();
    const otherKeys = generateLicenseKeyPair();
    expect(verifyPasswordOverrideToken(token, otherKeys.publicKeyPem)).toBeNull();
  });

  it("formats global Super Admin support contact summary cleanly", () => {
    expect(
      formatSupportContactSummary({
        support_name: "Nexus Support",
        support_phone: "+91 98765 43210",
        support_whatsapp: "+91 98765 43210",
        support_email: "help@nexuserp.in",
        payment_upi: "nexuserp@upi",
      })
    ).toBe("Phone: +91 98765 43210 | help@nexuserp.in | UPI: nexuserp@upi");

    expect(
      formatSupportContactSummary({
        support_name: "Nexus Support",
        support_phone: "",
        support_whatsapp: "",
        support_email: "",
        payment_upi: "",
      })
    ).toBeNull();
  });
});
