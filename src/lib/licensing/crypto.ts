import crypto from "crypto";
import type { LicensePayload } from "@/lib/licensing/types";

const TOKEN_PREFIX = "NX1";
const PW_OVERRIDE_PREFIX = "NXPW1";

export interface PasswordOverridePayload {
  v: 1;
  /** Target PC Machine Code (e.g. "NX-XXXX-XXXX-XXXX"), full SHA-256 machineId, or "*". */
  machineId: string;
  /** Optional target account email or username (if null, any matching account on that PC can reset). */
  targetIdentifier: string | null;
  /** ISO expiry timestamp (e.g. 24 hours from issue). */
  expiresAt: string;
  /** ISO issued timestamp. */
  issuedAt: string;
  /** One-time anti-replay nonce. */
  nonce: string;
}

export interface Ed25519KeyPair {
  publicKeyPem: string;
  privateKeyPem: string;
}

/** Generates a new Ed25519 keypair (private key stays strictly with Super Admin). */
export function generateLicenseKeyPair(): Ed25519KeyPair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return { publicKeyPem: publicKey, privateKeyPem: privateKey };
}

/**
 * Signs a LicensePayload into a compact, tamper-proof token (`NX1.<payload>.<sig>`).
 * Used by Super Admin / License Server to issue licenses and offline unlock/grace codes.
 */
export function signLicensePayload(payload: LicensePayload, privateKeyPem: string): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const data = Buffer.from(`${TOKEN_PREFIX}.${encoded}`, "utf8");
  const sig = crypto.sign(null, data, privateKeyPem).toString("base64url");
  return `${TOKEN_PREFIX}.${encoded}.${sig}`;
}

/**
 * Verifies a signed license or offline unlock/grace token using the embedded public key.
 * Returns null if the token was edited, forged, or malformed.
 */
export function verifyLicenseToken(token: string, publicKeyPem: string): LicensePayload | null {
  const cleaned = token.trim().replace(/\s+/g, "");
  const parts = cleaned.split(".");
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) return null;

  const [, encoded, sigB64] = parts;
  try {
    const data = Buffer.from(`${TOKEN_PREFIX}.${encoded}`, "utf8");
    const sig = Buffer.from(sigB64, "base64url");
    const ok = crypto.verify(null, data, publicKeyPem, sig);
    if (!ok) return null;

    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as LicensePayload;
    if (
      parsed.v !== 1 ||
      typeof parsed.licenseId !== "string" ||
      typeof parsed.dueDate !== "string" ||
      (parsed.status !== "active" && parsed.status !== "blocked") ||
      typeof parsed.nonce !== "string"
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/** Signs a one-time Super Admin Password Override token (`NXPW1.<payload>.<sig>`). */
export function signPasswordOverridePayload(
  payload: PasswordOverridePayload,
  privateKeyPem: string
): string {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const data = Buffer.from(`${PW_OVERRIDE_PREFIX}.${encoded}`, "utf8");
  const sig = crypto.sign(null, data, privateKeyPem).toString("base64url");
  return `${PW_OVERRIDE_PREFIX}.${encoded}.${sig}`;
}

/** Verifies a signed Super Admin Password Override token (`NXPW1...`). */
export function verifyPasswordOverrideToken(
  token: string,
  publicKeyPem: string
): PasswordOverridePayload | null {
  const cleaned = token.trim().replace(/\s+/g, "");
  const parts = cleaned.split(".");
  if (parts.length !== 3 || parts[0] !== PW_OVERRIDE_PREFIX) return null;

  const [, encoded, sigB64] = parts;
  try {
    const data = Buffer.from(`${PW_OVERRIDE_PREFIX}.${encoded}`, "utf8");
    const sig = Buffer.from(sigB64, "base64url");
    const ok = crypto.verify(null, data, publicKeyPem, sig);
    if (!ok) return null;

    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    ) as PasswordOverridePayload;
    if (
      parsed.v !== 1 ||
      typeof parsed.machineId !== "string" ||
      typeof parsed.expiresAt !== "string" ||
      typeof parsed.nonce !== "string"
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/** Signs local state (e.g., clock watermark) with an HMAC tied to machine + public key. */
export function signLocalEnvelope(dataJson: string, secretMaterial: string): string {
  return crypto.createHmac("sha256", secretMaterial).update(dataJson).digest("hex");
}

export function verifyLocalEnvelope(dataJson: string, sigHex: string, secretMaterial: string): boolean {
  const expected = signLocalEnvelope(dataJson, secretMaterial);
  if (sigHex.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(sigHex), Buffer.from(expected));
}
