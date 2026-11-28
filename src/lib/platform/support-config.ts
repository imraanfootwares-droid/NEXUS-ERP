import { query, withPlatformTx } from "@/lib/db";
import { isConfigured } from "@/lib/env";

export interface PlatformSupportConfig {
  support_name: string;
  support_phone: string;
  support_whatsapp: string;
  support_email: string;
  payment_upi: string;
}

export const DEFAULT_SUPPORT_CONFIG: PlatformSupportConfig = {
  support_name: "Nexus ERP Support",
  support_phone: "",
  support_whatsapp: "",
  support_email: "",
  payment_upi: "",
};

function sanitizeConfig(raw: unknown): PlatformSupportConfig {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const str = (k: keyof PlatformSupportConfig, fallback = "") =>
    typeof obj[k] === "string" ? obj[k].trim().slice(0, 120) : fallback;
  return {
    support_name: str("support_name", DEFAULT_SUPPORT_CONFIG.support_name) || DEFAULT_SUPPORT_CONFIG.support_name,
    support_phone: str("support_phone"),
    support_whatsapp: str("support_whatsapp"),
    support_email: str("support_email"),
    payment_upi: str("payment_upi"),
  };
}

export async function getPlatformSupportConfig(): Promise<PlatformSupportConfig> {
  if (!isConfigured.db) return DEFAULT_SUPPORT_CONFIG;
  try {
    const res = await query<{ value: unknown }>(
      "SELECT value FROM public.platform_settings WHERE key = 'support_contact' LIMIT 1"
    );
    if (!res.rows[0]) return DEFAULT_SUPPORT_CONFIG;
    return sanitizeConfig(res.rows[0].value);
  } catch {
    return DEFAULT_SUPPORT_CONFIG;
  }
}

export async function savePlatformSupportConfig(
  input: Partial<PlatformSupportConfig>
): Promise<PlatformSupportConfig> {
  const clean = sanitizeConfig({ ...DEFAULT_SUPPORT_CONFIG, ...input });
  await withPlatformTx(async (client) => {
    await client.query(
      `INSERT INTO public.platform_settings (key, value, updated_at)
       VALUES ('support_contact', $1::jsonb, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [JSON.stringify(clean)]
    );
  });
  return clean;
}

/** Builds a compact contact string for banners, lock screens & signed desktop licenses. */
export function formatSupportContactSummary(cfg: PlatformSupportConfig): string | null {
  const parts: string[] = [];
  if (cfg.support_phone) parts.push(`Phone: ${cfg.support_phone}`);
  if (cfg.support_whatsapp && cfg.support_whatsapp !== cfg.support_phone) {
    parts.push(`WhatsApp: ${cfg.support_whatsapp}`);
  }
  if (cfg.support_email) parts.push(cfg.support_email);
  if (cfg.payment_upi) parts.push(`UPI: ${cfg.payment_upi}`);
  return parts.length > 0 ? parts.join(" | ") : null;
}
