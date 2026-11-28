import crypto from "crypto";

const sha256 = (text: string) => crypto.createHash("sha256").update(text).digest("hex");

/**
 * Fingerprint of a database change file. Windows and Git rewrite line breaks, so a file
 * applied with one style must still match when read with the other. Any change to the
 * actual SQL still produces a different fingerprint.
 */
export function migrationChecksums(sql: string): { checksum: string; accepted: string[] } {
  const unix = sql.replace(/\r\n/g, "\n");
  const checksum = sha256(unix);
  return { checksum, accepted: [checksum, sha256(unix.replace(/\n/g, "\r\n"))] };
}
