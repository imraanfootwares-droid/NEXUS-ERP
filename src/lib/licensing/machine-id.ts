import { execSync } from "child_process";
import crypto from "crypto";
import os from "os";

let cachedMachineId: string | null = null;

function readWindowsMachineGuid(): string | null {
  if (process.platform !== "win32") return null;
  try {
    const out = execSync(
      'reg query "HKLM\\SOFTWARE\\Microsoft\\Cryptography" /v MachineGuid',
      { encoding: "utf8", timeout: 3000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }
    );
    const match = out.match(/MachineGuid\s+REG_SZ\s+([^\r\n]+)/i);
    return match?.[1]?.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Returns a stable SHA-256 hardware fingerprint for this Windows PC.
 * Used to bind licenses and offline unlock codes to a single machine.
 */
export function getMachineId(): string {
  if (cachedMachineId) return cachedMachineId;
  const guid = readWindowsMachineGuid();
  const cpuModel = os.cpus()[0]?.model ?? "cpu";
  const seed = guid
    ? `win-guid:${guid}`
    : `fallback:${os.hostname()}:${os.platform()}:${os.arch()}:${cpuModel}`;
  cachedMachineId = crypto.createHash("sha256").update(seed).digest("hex");
  return cachedMachineId;
}

/**
 * Formats a short, human-readable Machine Code (e.g. "NX-A1B2-C3D4-E5F6")
 * that the shop owner can read over the phone or send on WhatsApp to Super Admin.
 */
export function formatMachineCode(machineId: string): string {
  const upper = machineId.slice(0, 12).toUpperCase();
  return `NX-${upper.slice(0, 4)}-${upper.slice(4, 8)}-${upper.slice(8, 12)}`;
}
