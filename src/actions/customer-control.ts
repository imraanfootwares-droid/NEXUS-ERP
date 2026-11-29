"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  adminSetUserPasswordAction,
  provisionTenantAction,
  recordTenantPaymentAction,
  updateTenantTierAction,
} from "@/actions/platform";
import { setAccessBlockAction } from "@/actions/access-control";
import { setPersonTierAction } from "@/actions/platform-org";
import { getServerSessionContext } from "@/lib/auth/session";
import type { TierKey } from "@/lib/constants/saas";
import type { VerticalKey } from "@/types/database";
import { withPlatformTx } from "@/lib/db";
import { isDesktopMode } from "@/lib/env";
import { APP_CHANNEL_LABEL, dueDateEndIso, DESKTOP_AUTO_GRACE_DAYS } from "@/lib/platform/customer-state";
import {
  LICENSE_TENANT_COLUMNS,
  readSigningPrivateKey,
  signTenantLicense,
  type LicenseTenant,
} from "@/lib/platform/license-signing";
import { formatSupportContactSummary, getPlatformSupportConfig } from "@/lib/platform/support-config";

/**
 * Everything the Super Admin does from the customer control panel. Results are
 * returned (not thrown) so the real reason reaches the screen in production.
 */
export type ControlResult<T = object> = ({ ok: true } & T) | { ok: false; error: string };

async function requireAdmin() {
  const ctx = await getServerSessionContext("platform");
  if (isDesktopMode() || !ctx || !ctx.user.is_platform_admin) {
    throw new Error("Platform Super Admin access required.");
  }
  return ctx;
}

async function run<T extends object = object>(fn: () => Promise<T | void>): Promise<ControlResult<T>> {
  try {
    const out = await fn();
    return { ok: true, ...((out ?? {}) as T) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Something went wrong." };
  }
}

function refresh(tenantId: string) {
  revalidatePath("/platform");
  revalidatePath("/platform/tenants");
  revalidatePath(`/platform/tenants/${tenantId}`);
  revalidatePath("/platform", "layout");
  revalidatePath("/dashboard", "layout");
}

const uuid = z.string().uuid();
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a valid date.");

async function audit(tenantId: string, actorId: string, action: string, metadata: object) {
  await withPlatformTx(async (client) => {
    await client.query(
      `INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, $2, $3, 'tenant', ($1::uuid)::text, $4)`,
      [tenantId, actorId, action, JSON.stringify(metadata)]
    );
  });
}

const newCustomerSchema = z.object({
  appChannel: z.enum(["web", "desktop"]),
  businessName: z.string().trim().min(2, "Enter the business name.").max(120),
  ownerName: z.string().trim().min(2, "Enter the owner's name.").max(120),
  email: z.string().trim().toLowerCase().email("Enter a valid email. They sign in with it."),
  phone: z.string().trim().max(30),
  tier: z.enum(["tier_1", "tier_2", "tier_3", "tier_4"]),
  yearlyPrice: z.number().min(0).max(999999999).nullable(),
  dueDate: dateOnly.nullable(),
  verticalKey: z.enum(["footwear", "apparel", "electronics", "fmcg", "hardware", "custom"]),
  stateCode: z.string().regex(/^\d{2}$/, "Pick the shop's state."),
  gstin: z.string().trim().max(15),
  customDomain: z.string().trim().max(120),
  password: z.string().trim().max(128),
});

/** Adds a customer from the short form and returns the sign-in to send them. */
export async function createCustomerAction(
  input: z.input<typeof newCustomerSchema>
): Promise<ControlResult<{ tenantId: string; password: string }>> {
  return run<{ tenantId: string; password: string }>(async () => {
    await requireAdmin();
    const parsed = newCustomerSchema.safeParse(input);
    if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Check the form.");
    const c = parsed.data;
    if (c.appChannel === "desktop" && !c.dueDate) {
      throw new Error("Pick a renewal date. Without it the Windows app would never expire.");
    }
    if (c.password && c.password.length < 8) throw new Error("The password needs at least 8 characters.");

    const baseSlug =
      c.businessName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "shop";
    const slug = await withPlatformTx(async (client) => {
      const used = await client.query<{ name: string }>(
        `SELECT t.name FROM public.profiles p JOIN public.tenants t ON t.id = p.tenant_id
         WHERE LOWER(p.email) = $1 LIMIT 1`,
        [c.email]
      );
      if (used.rows[0]) {
        throw new Error(`This email already belongs to a person in “${used.rows[0].name}”. Use a different email.`);
      }
      const taken = await client.query<{ slug: string }>(
        "SELECT slug FROM public.tenants WHERE slug = $1 OR slug LIKE $1 || '-%'",
        [baseSlug]
      );
      const slugs = new Set(taken.rows.map((r) => r.slug));
      let candidate = baseSlug;
      for (let n = 2; slugs.has(candidate); n++) candidate = `${baseSlug}-${n}`;
      return candidate;
    });

    const created = await provisionTenantAction({
      name: c.businessName,
      slug,
      customDomain: c.customDomain,
      verticalKey: c.verticalKey as VerticalKey,
      tier: c.tier,
      ownerName: c.ownerName,
      ownerEmail: c.email,
      ownerPhone: c.phone || null,
      ownerPassword: c.password || undefined,
      appChannel: c.appChannel,
      yearlyRenewalPrice: c.yearlyPrice,
      amcRenewalDate: c.dueDate ?? undefined,
      branches: [{ name: "Main Shop", code: "MAIN", type: "retail", gstin: c.gstin, stateCode: c.stateCode }],
    });
    refresh(created.tenantId);
    return { tenantId: created.tenantId, password: created.tempPassword };
  });
}

export async function blockCustomerAction(input: {
  tenantId: string;
  blocked: boolean;
  message?: string;
  amountDue?: number | null;
}): Promise<ControlResult> {
  return run(async () => {
    await requireAdmin();
    const tenantId = uuid.parse(input.tenantId);
    await setAccessBlockAction({
      target: "business",
      id: tenantId,
      blocked: input.blocked,
      message: input.message,
      amountDue: input.amountDue ?? null,
    });
    if (!input.blocked) {
      // Unblock also lifts the older "suspended" switch so one button always restores access.
      await withPlatformTx(async (client) => {
        await client.query("UPDATE public.tenants SET status = 'active' WHERE id = $1 AND deleted_at IS NULL", [
          tenantId,
        ]);
      });
    }
    refresh(tenantId);
  });
}

export async function setCustomerPlanAction(tenantId: string, tier: TierKey): Promise<ControlResult> {
  return run(async () => {
    await requireAdmin();
    z.enum(["tier_1", "tier_2", "tier_3", "tier_4"]).parse(tier);
    await updateTenantTierAction(uuid.parse(tenantId), tier);
    refresh(tenantId);
  });
}

export async function saveRenewalAction(input: {
  tenantId: string;
  dueDate: string | null;
  yearlyPrice: number | null;
  notes?: string | null;
}): Promise<ControlResult> {
  return run(async () => {
    const ctx = await requireAdmin();
    const tenantId = uuid.parse(input.tenantId);
    const dueDate = input.dueDate ? dateOnly.parse(input.dueDate) : null;
    const price = input.yearlyPrice === null ? null : z.number().min(0).max(999999999).parse(input.yearlyPrice);
    await withPlatformTx(async (client) => {
      const res = await client.query(
        `UPDATE public.tenants
         SET amc_renewal_date = $2::date, yearly_renewal_price = $3, renewal_notes = $4,
             grace_until = CASE WHEN amc_renewal_date IS DISTINCT FROM $2::date THEN NULL ELSE grace_until END
         WHERE id = $1`,
        [tenantId, dueDate, price, input.notes?.trim() || null]
      );
      if (res.rowCount === 0) throw new Error("Customer not found.");
    });
    await audit(tenantId, ctx.user.id, "platform.renewal_updated", { dueDate, price });
    refresh(tenantId);
  });
}

/**
 * Gives a Windows app customer extra days before the app locks. Days count from
 * today (or from the normal lock date if that is later). Zero removes the extension.
 */
export async function grantExtraDaysAction(tenantId: string, days: number): Promise<ControlResult> {
  return run(async () => {
    const ctx = await requireAdmin();
    uuid.parse(tenantId);
    const n = z.number().int().min(0).max(365).parse(days);
    let until: string | null = null;
    await withPlatformTx(async (client) => {
      const res = await client.query<{ due: string | null }>(
        "SELECT amc_renewal_date::text AS due FROM public.tenants WHERE id = $1 FOR UPDATE",
        [tenantId]
      );
      if (!res.rows[0]) throw new Error("Customer not found.");
      if (n > 0) {
        const due = res.rows[0].due;
        if (!due) throw new Error("Set a renewal date first.");
        const normalLock = Date.parse(dueDateEndIso(due)) + DESKTOP_AUTO_GRACE_DAYS * 86_400_000;
        until = new Date(Math.max(Date.now(), normalLock) + n * 86_400_000).toISOString();
      }
      await client.query("UPDATE public.tenants SET grace_until = $2 WHERE id = $1", [tenantId, until]);
    });
    await audit(tenantId, ctx.user.id, "platform.extra_days_granted", { days: n, until });
    refresh(tenantId);
  });
}

export async function setAppChannelAction(tenantId: string, channel: "web" | "desktop"): Promise<ControlResult> {
  return run(async () => {
    const ctx = await requireAdmin();
    uuid.parse(tenantId);
    z.enum(["web", "desktop"]).parse(channel);
    await withPlatformTx(async (client) => {
      if (channel === "desktop") {
        const owner = await client.query(
          "SELECT 1 FROM public.profiles WHERE tenant_id = $1 AND role = 'owner' AND email IS NOT NULL AND deleted_at IS NULL",
          [tenantId]
        );
        if (owner.rows.length === 0) {
          throw new Error("The owner needs an email address to sign in on the Windows app. Add one first.");
        }
      }
      const res = await client.query("UPDATE public.tenants SET app_channel = $2 WHERE id = $1", [tenantId, channel]);
      if (res.rowCount === 0) throw new Error("Customer not found.");
    });
    await audit(tenantId, ctx.user.id, "platform.app_channel_changed", { channel: APP_CHANNEL_LABEL[channel] });
    refresh(tenantId);
  });
}

/** Unlinks the current PC so the owner can sign in on a new one. The old PC locks on its next check. */
export async function allowNewPcAction(tenantId: string): Promise<ControlResult> {
  return run(async () => {
    const ctx = await requireAdmin();
    uuid.parse(tenantId);
    await withPlatformTx(async (client) => {
      await client.query(
        `UPDATE public.tenants
         SET desktop_revoked_token_hash = COALESCE(desktop_device_token_hash, desktop_revoked_token_hash),
             desktop_device_token_hash = NULL, desktop_machine_id = NULL, desktop_machine_code = NULL,
             desktop_last_seen_at = NULL, desktop_app_version = NULL
         WHERE id = $1`,
        [tenantId]
      );
    });
    await audit(tenantId, ctx.user.id, "platform.desktop_pc_unlinked", {});
    refresh(tenantId);
  });
}

/**
 * The no-internet fallback: one activation key carrying the customer's current
 * plan, renewal date, extra days and block status. Nothing to choose.
 */
export async function createActivationKeyAction(
  tenantId: string,
  machineCode: string
): Promise<ControlResult<{ key: string }>> {
  return run<{ key: string }>(async () => {
    const ctx = await requireAdmin();
    uuid.parse(tenantId);
    const code = machineCode.trim().toUpperCase();
    if (!/^NX-[A-Z0-9-]{6,}$/.test(code)) {
      throw new Error("Enter the PC code shown on the customer's activation screen (starts with NX-).");
    }
    const privateKey = readSigningPrivateKey();
    if (!privateKey) {
      throw new Error("Activation is not set up on this server yet: add NEXUS_LICENSE_PRIVATE_KEY to your hosting settings.");
    }
    const contact = formatSupportContactSummary(await getPlatformSupportConfig());
    const key = await withPlatformTx(async (client) => {
      const res = await client.query<LicenseTenant>(
        `SELECT ${LICENSE_TENANT_COLUMNS} FROM public.tenants WHERE id = $1`,
        [tenantId]
      );
      const t = res.rows[0];
      if (!t) throw new Error("Customer not found.");
      if (t.kyc_status !== "approved") throw new Error("Approve this customer first.");
      if (t.app_channel !== "desktop") throw new Error("Switch this customer to the Windows app first.");
      const pc = await client.query<{ desktop_machine_id: string | null; desktop_machine_code: string | null }>(
        "SELECT desktop_machine_id, desktop_machine_code FROM public.tenants WHERE id = $1 FOR UPDATE",
        [tenantId]
      );
      const linked = pc.rows[0];
      if (linked?.desktop_machine_id && linked.desktop_machine_code !== code) {
        throw new Error(
          `This shop is linked to PC ${linked.desktop_machine_code}. To move to another PC, press “Allow a new PC” first.`
        );
      }
      await client.query("UPDATE public.tenants SET desktop_machine_code = $2 WHERE id = $1", [tenantId, code]);
      return signTenantLicense(t, { machineId: code, contact }, privateKey);
    });
    await audit(tenantId, ctx.user.id, "platform.activation_key_created", { machineCode: code });
    refresh(tenantId);
    return { key };
  });
}

export async function setCustomerPasswordAction(
  tenantId: string,
  userId: string,
  password: string,
  mustChange: boolean
): Promise<ControlResult> {
  return run(async () => {
    await requireAdmin();
    await adminSetUserPasswordAction(uuid.parse(userId), password, mustChange);
    refresh(tenantId);
  });
}

export async function setUserBlockAction(
  tenantId: string,
  userId: string,
  blocked: boolean
): Promise<ControlResult> {
  return run(async () => {
    await requireAdmin();
    await setAccessBlockAction({
      target: "user",
      id: uuid.parse(userId),
      blocked,
      message: blocked ? "Your account has been paused by the administrator." : undefined,
    });
    refresh(tenantId);
  });
}

export async function setUserTierAction(tenantId: string, userId: string, tier: TierKey): Promise<ControlResult> {
  return run(async () => {
    await requireAdmin();
    await setPersonTierAction(uuid.parse(userId), z.enum(["tier_1", "tier_2", "tier_3", "tier_4"]).parse(tier));
    refresh(tenantId);
  });
}

export async function recordCustomerPaymentAction(
  input: Parameters<typeof recordTenantPaymentAction>[0]
): Promise<ControlResult> {
  return run(async () => {
    await requireAdmin();
    await recordTenantPaymentAction(input);
    refresh(input.tenantId);
  });
}

/** Web app: gives one business its own yearly bill limit. Null puts it back on the plan's number. */
export async function setBillLimitAction(tenantId: string, limit: number | null): Promise<ControlResult> {
  return run(async () => {
    const ctx = await requireAdmin();
    uuid.parse(tenantId);
    if (limit !== null && (!Number.isInteger(limit) || limit < 0 || limit > 10_000_000)) {
      throw new Error("Enter a whole number of bills, or leave it empty.");
    }
    await withPlatformTx(async (client) => {
      const res = await client.query("UPDATE public.tenants SET max_bills_per_year = $2 WHERE id = $1", [tenantId, limit]);
      if (!res.rowCount) throw new Error("Customer not found.");
    });
    await audit(tenantId, ctx.user.id, "platform.bill_limit_changed", { limit: limit ?? "plan" });
    refresh(tenantId);
  });
}
