"use server";

import crypto from "crypto";
import { cookies, headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  IMPERSONATE_COOKIE_NAME,
  IMPERSONATE_TTL_SECONDS,
  generateTempPassword,
  hashPassword,
  signImpersonationToken,
} from "@/lib/auth/crypto";
import { ONLINE_CATALOGUE_MAX_LIMIT } from "@/lib/online-catalogue/protocol";
import { signPasswordOverridePayload, type PasswordOverridePayload } from "@/lib/licensing/crypto";
import { readSigningPrivateKey } from "@/lib/platform/license-signing";
import { savePlatformSupportConfig, type PlatformSupportConfig } from "@/lib/platform/support-config";
import { getServerSessionContext } from "@/lib/auth/session";
import {
  getDependentFeatures,
  getRequiredPrerequisites,
  isFeatureEnabled,
} from "@/lib/auth/access";
import { VERTICAL_PRESETS } from "@/lib/catalog/verticals";
import {
  PERMISSION_DEFINITIONS,
  TIER_META,
  type FeatureKey,
  type TenantRole,
  type TenantStatus,
  type TierKey,
} from "@/lib/constants/saas";
import { withPlatformTx } from "@/lib/db";
import type { VerticalKey } from "@/types/database";

async function requirePlatformAdmin() {
  const ctx = await getServerSessionContext("platform");
  if (!ctx || !ctx.user.is_platform_admin) {
    throw new Error("Platform Super Admin access required.");
  }
  return ctx;
}

export async function provisionTenantAction(input: {
  name: string;
  slug: string;
  customDomain?: string;
  verticalKey: VerticalKey;
  tier: TierKey;
  ownerName: string;
  ownerEmail: string;
  /** Optional: people can always sign in with their email. */
  ownerUsername?: string;
  ownerPhone?: string | null;
  ownerPassword?: string;
  maxUsers?: number;
  maxBranches?: number;
  maxStorageMb?: number;
  amcRenewalDate?: string;
  yearlyRenewalPrice?: number | null;
  renewalNotes?: string | null;
  desktopMachineCode?: string | null;
  appChannel?: "web" | "desktop";
  branches: Array<{ name: string; code: string; type: "factory" | "retail" | "warehouse"; gstin?: string; stateCode: string }>;
}) {
  const ctx = await requirePlatformAdmin();
  const cleanSlug = input.slug.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-");
  const cleanDomain = input.customDomain?.trim().toLowerCase().replace(/^https?:\/\//, "").split("/")[0] || null;
  const tierMeta = TIER_META[input.tier];
  const tempPassword = input.ownerPassword?.trim() || generateTempPassword(10);

  if (tempPassword.length < 8) {
    throw new Error("Owner password must be at least 8 characters.");
  }
  const appChannel = input.appChannel === "desktop" ? "desktop" : "web";
  if (appChannel === "desktop" && !input.ownerEmail.trim()) {
    throw new Error("Windows app customers sign in with their email. Please enter the owner's email.");
  }

  const safeRenewalPrice =
    input.yearlyRenewalPrice !== undefined && input.yearlyRenewalPrice !== null && Number.isFinite(Number(input.yearlyRenewalPrice))
      ? Math.max(0, Number(input.yearlyRenewalPrice))
      : null;

  const tenantId = await withPlatformTx(async (client) => {
    const tRes = await client.query<{ id: string }>(
      `INSERT INTO public.tenants (name, slug, custom_domain, vertical_key, tier, max_users, max_branches, max_storage_mb, amc_renewal_date, yearly_renewal_price, renewal_notes, desktop_machine_code, app_channel, kyc_phone)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       RETURNING id`,
      [
        input.name.trim(),
        cleanSlug,
        cleanDomain,
        input.verticalKey,
        input.tier,
        input.maxUsers ?? tierMeta.maxUsers,
        input.maxBranches ?? tierMeta.maxBranches,
        input.maxStorageMb ?? 250,
        input.amcRenewalDate || null,
        safeRenewalPrice,
        input.renewalNotes?.trim() || null,
        input.desktopMachineCode?.trim().toUpperCase() || null,
        appChannel,
        input.ownerPhone?.trim() || null,
      ]
    );
    const tid = tRes.rows[0].id;

    // Always seed all 30 x 3 role permission rows
    for (const p of PERMISSION_DEFINITIONS) {
      for (const role of ["owner", "branch_admin", "worker"] as const) {
        await client.query(
          `INSERT INTO public.tenant_role_permissions (tenant_id, role, permission_key, allowed)
           VALUES ($1, $2, $3, $4)`,
          [tid, role, p.key, p[role]]
        );
      }
    }

    // Seed vertical preset UOM, variant axes & custom fields
    const preset = VERTICAL_PRESETS[input.verticalKey];
    await client.query(
      "INSERT INTO public.uoms (tenant_id, code, allow_decimal) VALUES ($1, $2, $3)",
      [tid, preset.defaultUom, preset.allowDecimal]
    );
    for (let i = 0; i < preset.defaultAxes.length; i++) {
      const ax = preset.defaultAxes[i];
      await client.query(
        `INSERT INTO public.variant_axis_definitions (tenant_id, name, preset_values, ratio_presets, sort_order)
         VALUES ($1, $2, $3, $4, $5)`,
        [tid, ax.name, ax.preset_values, JSON.stringify(ax.ratio_presets), i]
      );
    }
    for (let i = 0; i < preset.defaultCustomFields.length; i++) {
      const cf = preset.defaultCustomFields[i];
      await client.query(
        `INSERT INTO public.custom_field_definitions (tenant_id, field_key, label, field_type, options, show_on_bill, show_on_website, show_in_catalogue, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [tid, cf.field_key, cf.label, cf.field_type, cf.options, cf.show_on_bill, cf.show_on_website, cf.show_in_catalogue, i]
      );
    }

    // Seed branches & initial POS device #1
    const branchesToCreate =
      input.branches.length > 0
        ? input.branches
        : [{ name: "Main Branch", code: "MAIN", type: "retail" as const, stateCode: "33" }];

    for (let i = 0; i < branchesToCreate.length; i++) {
      const b = branchesToCreate[i];
      const bRes = await client.query<{ id: string }>(
        `INSERT INTO public.branches (tenant_id, name, code, type, gstin, state_code, is_default)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [tid, b.name.trim(), b.code.trim().toUpperCase().slice(0, 4), b.type, b.gstin?.trim().toUpperCase() || null, b.stateCode || "33", i === 0]
      );
      await client.query(
        "INSERT INTO public.devices (tenant_id, branch_id, device_no, label) VALUES ($1, $2, 1, $3)",
        [tid, bRes.rows[0].id, `${b.code.toUpperCase()} Counter 1`]
      );
    }

    // Seed default A4 bill template
    await client.query(
      `INSERT INTO public.bill_templates (tenant_id, name, format, is_default, config)
       VALUES ($1, 'Standard A4 GST Invoice', 'a4', true, $2)`,
      [
        tid,
        JSON.stringify({
          header_title: input.name.trim().toUpperCase(),
          header_subtitle: "GST Tax Invoice",
          footer_note: "Thank you for your business!",
          terms: "Goods once sold can be exchanged within 7 days with original bill.",
          accent_color: "#0284c7",
          show_logo: true,
          show_hsn: true,
          show_gst_summary: true,
          show_discount: true,
          show_custom_fields: false,
          show_upi_qr: true,
        }),
      ]
    );

    // Seed Tenant Owner user
    await client.query(
      `INSERT INTO public.profiles (tenant_id, role, full_name, email, username, password_hash, must_change_password, password_set_by_admin_at, phone)
       VALUES ($1, 'owner', $2, $3, $4, $5, true, now(), $6)`,
      [
        tid,
        input.ownerName.trim(),
        input.ownerEmail.trim().toLowerCase() || null,
        input.ownerUsername?.trim().toLowerCase() || null,
        hashPassword(tempPassword),
        input.ownerPhone?.trim() || null,
      ]
    );

    await client.query(
      `INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, $2, 'platform.tenant_provisioned', 'tenant', ($1::uuid)::text, $3)`,
      [tid, ctx.user.id, JSON.stringify({ tier: input.tier, vertical: input.verticalKey })]
    );

    return tid;
  });

  revalidatePath("/platform/tenants");
  return { tenantId, tempPassword };
}

export async function updateTenantTierAction(tenantId: string, nextTier: TierKey) {
  const ctx = await requirePlatformAdmin();
  await withPlatformTx(async (client) => {
    const oldRes = await client.query<{ tier: TierKey; max_branches: number }>(
      "SELECT tier, max_branches FROM public.tenants WHERE id = $1 FOR UPDATE",
      [tenantId]
    );
    const old = oldRes.rows[0];
    if (!old) throw new Error("Tenant not found");

    const nextMeta = TIER_META[nextTier];
    const nextMaxBranches = Math.max(old.max_branches, nextMeta.maxBranches);

    await client.query(
      "UPDATE public.tenants SET tier = $1, max_branches = GREATEST(max_branches, $2) WHERE id = $3",
      [nextTier, nextMeta.maxBranches, tenantId]
    );

    // If stock was turned back on from off, show stock outdated banner
    if (
      (old.tier === "tier_1" && nextTier !== "tier_1")
    ) {
      await client.query("UPDATE public.tenants SET stock_outdated_banner = true WHERE id = $1", [tenantId]);
    }

    // Mark branches read-only if over quota
    await client.query(
      `WITH ranked AS (
         SELECT id, ROW_NUMBER() OVER (ORDER BY is_default DESC, created_at ASC) AS rn
         FROM public.branches WHERE tenant_id = $1
       )
       UPDATE public.branches b SET is_read_only = (r.rn > $2)
       FROM ranked r WHERE b.id = r.id`,
      [tenantId, nextMaxBranches]
    );

    await client.query(
      `INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, $2, 'platform.tier_changed', 'tenant', ($1::uuid)::text, $3)`,
      [tenantId, ctx.user.id, JSON.stringify({ from: old.tier, to: nextTier })]
    );
  });
  revalidatePath(`/platform/tenants/${tenantId}`);
  revalidatePath("/platform/tenants");
}

export async function setFeatureOverrideAction(
  tenantId: string,
  featureKey: FeatureKey,
  mode: "inherit" | "enable" | "disable",
  autoResolveDependencies = true
) {
  const ctx = await requirePlatformAdmin();
  await withPlatformTx(async (client) => {
    const res = await client.query<{
      tier: TierKey;
      feature_overrides: Partial<Record<FeatureKey, boolean>>;
      max_branches: number;
    }>("SELECT tier, feature_overrides, max_branches FROM public.tenants WHERE id = $1 FOR UPDATE", [tenantId]);
    const t = res.rows[0];
    if (!t) throw new Error("Tenant not found");

    const wasStockEnabled = isFeatureEnabled(t, "dynamic_stock_matrix");
    const nextOverrides: Partial<Record<FeatureKey, boolean>> = { ...(t.feature_overrides ?? {}) };

    if (mode === "inherit") {
      delete nextOverrides[featureKey];
    } else if (mode === "enable") {
      nextOverrides[featureKey] = true;
      if (autoResolveDependencies) {
        for (const reqKey of getRequiredPrerequisites(featureKey)) {
          if (!isFeatureEnabled({ tier: t.tier, feature_overrides: nextOverrides }, reqKey)) {
            nextOverrides[reqKey] = true;
          }
        }
      }
    } else {
      nextOverrides[featureKey] = false;
      for (const depKey of getDependentFeatures(featureKey)) {
        if (isFeatureEnabled({ tier: t.tier, feature_overrides: nextOverrides }, depKey)) {
          nextOverrides[depKey] = false;
        }
      }
    }

    let nextMaxBranches = t.max_branches;
    if (isFeatureEnabled({ tier: t.tier, feature_overrides: nextOverrides }, "stock_transfers") && nextMaxBranches < 2) {
      nextMaxBranches = 2;
    }

    const nowStockEnabled = isFeatureEnabled({ tier: t.tier, feature_overrides: nextOverrides }, "dynamic_stock_matrix");
    const showOutdated = !wasStockEnabled && nowStockEnabled;

    await client.query(
      `UPDATE public.tenants
       SET feature_overrides = $1, max_branches = $2, stock_outdated_banner = stock_outdated_banner OR $3
       WHERE id = $4`,
      [JSON.stringify(nextOverrides), nextMaxBranches, showOutdated, tenantId]
    );

    await client.query(
      `INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, $2, 'platform.feature_override', 'tenant', ($1::uuid)::text, $3)`,
      [tenantId, ctx.user.id, JSON.stringify({ featureKey, mode })]
    );
  });
  revalidatePath(`/platform/tenants/${tenantId}`);
}

export async function applyFeatureOverridesBatchAction(
  tenantId: string,
  overrides: Partial<Record<FeatureKey, boolean>>,
  presetLabel: string
) {
  const ctx = await requirePlatformAdmin();
  await withPlatformTx(async (client) => {
    const res = await client.query<{
      tier: TierKey;
      feature_overrides: Partial<Record<FeatureKey, boolean>>;
      max_branches: number;
    }>("SELECT tier, feature_overrides, max_branches FROM public.tenants WHERE id = $1 FOR UPDATE", [tenantId]);
    const t = res.rows[0];
    if (!t) throw new Error("Tenant not found");

    const wasStockEnabled = isFeatureEnabled(t, "dynamic_stock_matrix");
    const nextOverrides: Partial<Record<FeatureKey, boolean>> = { ...overrides };

    let nextMaxBranches = t.max_branches;
    if (isFeatureEnabled({ tier: t.tier, feature_overrides: nextOverrides }, "stock_transfers") && nextMaxBranches < 2) {
      nextMaxBranches = 2;
    }

    const nowStockEnabled = isFeatureEnabled({ tier: t.tier, feature_overrides: nextOverrides }, "dynamic_stock_matrix");
    const showOutdated = !wasStockEnabled && nowStockEnabled;

    await client.query(
      `UPDATE public.tenants
       SET feature_overrides = $1, max_branches = $2, stock_outdated_banner = stock_outdated_banner OR $3
       WHERE id = $4`,
      [JSON.stringify(nextOverrides), nextMaxBranches, showOutdated, tenantId]
    );

    await client.query(
      `INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, $2, 'platform.feature_preset_applied', 'tenant', ($1::uuid)::text, $3)`,
      [tenantId, ctx.user.id, JSON.stringify({ presetLabel, overrideCount: Object.keys(nextOverrides).length })]
    );
  });
  revalidatePath(`/platform/tenants/${tenantId}`);
  revalidatePath("/platform/tenants");
}

export async function updateTenantQuotasAndStatusAction(
  tenantId: string,
  input: {
    status: TenantStatus;
    maxUsers: number;
    maxBranches: number;
    maxStorageMb: number;
    maxProductPhotos?: number;
    maxRevisionsPerBill?: number;
    revisionRetentionDays?: number;
    onlineCatalogueLimit?: number;
    amcRenewalDate?: string | null;
    yearlyRenewalPrice?: number | null;
    renewalNotes?: string | null;
    desktopMachineCode?: string | null;
    customDomain: string | null;
  }
) {
  const ctx = await requirePlatformAdmin();
  const safeMaxPhotos = Math.max(10, Math.min(10000, Math.round(Number(input.maxProductPhotos ?? 200) || 200)));
  const safeMaxRevs = Math.max(5, Math.min(500, Math.round(Number(input.maxRevisionsPerBill ?? 50) || 50)));
  const safeRetentionDays = Math.max(7, Math.min(3650, Math.round(Number(input.revisionRetentionDays ?? 180) || 180)));
  // Left as it is when not sent. Zero turns the Windows online catalogue off.
  const safeOnlineLimit =
    input.onlineCatalogueLimit === undefined
      ? null
      : Math.max(0, Math.min(ONLINE_CATALOGUE_MAX_LIMIT, Math.round(Number(input.onlineCatalogueLimit) || 0)));
  const safeRenewalPrice =
    input.yearlyRenewalPrice !== undefined && input.yearlyRenewalPrice !== null && String(input.yearlyRenewalPrice).trim() !== ""
      ? Math.max(0, Number(input.yearlyRenewalPrice))
      : null;
  if (safeRenewalPrice !== null && !Number.isFinite(safeRenewalPrice)) {
    throw new Error("Yearly renewal price must be a valid non-negative number.");
  }

  await withPlatformTx(async (client) => {
    const cleanDomain = input.customDomain?.trim().toLowerCase().replace(/^https?:\/\//, "").split("/")[0] || null;
    await client.query(
      `UPDATE public.tenants
       SET status = $1, max_users = $2, max_branches = $3, max_storage_mb = $4,
           max_product_photos = $5, max_revisions_per_bill = $6, revision_retention_days = $7,
           amc_renewal_date = CASE WHEN $14 THEN $8::date ELSE amc_renewal_date END, custom_domain = $9,
           yearly_renewal_price = CASE WHEN $15 THEN $10::numeric ELSE yearly_renewal_price END,
           renewal_notes = CASE WHEN $16 THEN $11 ELSE renewal_notes END,
           desktop_machine_code = CASE WHEN $17 THEN $12 ELSE desktop_machine_code END,
           online_catalogue_limit = COALESCE($18::int, online_catalogue_limit)
       WHERE id = $13`,
      [
        input.status,
        input.maxUsers,
        input.maxBranches,
        input.maxStorageMb,
        safeMaxPhotos,
        safeMaxRevs,
        safeRetentionDays,
        input.amcRenewalDate || null,
        cleanDomain,
        safeRenewalPrice,
        input.renewalNotes?.trim() || null,
        input.desktopMachineCode?.trim().toUpperCase() || null,
        tenantId,
        input.amcRenewalDate !== undefined,
        input.yearlyRenewalPrice !== undefined,
        input.renewalNotes !== undefined,
        input.desktopMachineCode !== undefined,
        safeOnlineLimit,
      ]
    );

    // Bump session_version on suspension so active JWTs are immediately revoked
    if (input.status === "suspended") {
      await client.query("UPDATE public.profiles SET session_version = session_version + 1 WHERE tenant_id = $1", [
        tenantId,
      ]);
    }

    // Mark branches beyond max_branches as read-only
    await client.query(
      `WITH ranked AS (
         SELECT id, ROW_NUMBER() OVER (ORDER BY is_default DESC, created_at ASC) AS rn
         FROM public.branches WHERE tenant_id = $1
       )
       UPDATE public.branches b SET is_read_only = (r.rn > $2)
       FROM ranked r WHERE b.id = r.id`,
      [tenantId, input.maxBranches]
    );

    await client.query(
      `INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, $2, 'platform.tenant_updated', 'tenant', ($1::uuid)::text, $3)`,
      [tenantId, ctx.user.id, JSON.stringify({ status: input.status, maxBranches: input.maxBranches })]
    );
  });
  revalidatePath(`/platform/tenants/${tenantId}`);
  revalidatePath("/platform/tenants");
}

export async function adminSetUserPasswordAction(
  targetUserId: string,
  newPassword: string,
  mustChangePassword = true
) {
  const ctx = await requirePlatformAdmin();
  if (newPassword.length < 8) {
    throw new Error("Password must be at least 8 characters.");
  }
  await withPlatformTx(async (client) => {
    const uRes = await client.query<{ tenant_id: string | null; username: string | null }>(
      "SELECT tenant_id, username FROM public.profiles WHERE id = $1 FOR UPDATE",
      [targetUserId]
    );
    const u = uRes.rows[0];
    if (!u) throw new Error("User not found");
    if (u.username && newPassword.toLowerCase() === u.username.toLowerCase()) {
      throw new Error("Password cannot match username.");
    }

    await client.query(
      `UPDATE public.profiles
       SET password_hash = $1, must_change_password = $2, session_version = session_version + 1,
           failed_login_count = 0, locked_until = NULL, password_set_by_admin_at = now()
       WHERE id = $3`,
      [hashPassword(newPassword), mustChangePassword, targetUserId]
    );

    await client.query(
      `UPDATE public.password_reset_requests
       SET status = 'resolved', resolved_by = $1, resolved_at = now()
       WHERE user_id = $2 AND status = 'pending'`,
      [ctx.user.id, targetUserId]
    );

    await client.query(
      `INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, $2, 'platform.password_reset', 'profile', $3, $4)`,
      [u.tenant_id, ctx.user.id, targetUserId, JSON.stringify({ mustChangePassword })]
    );
  });
  revalidatePath("/platform");
  revalidatePath("/platform/tenants");
}

export async function updatePermissionMatrixAction(
  tenantId: string,
  role: TenantRole,
  permissionKey: string,
  allowed: boolean
) {
  const ctx = await requirePlatformAdmin();
  await withPlatformTx(async (client) => {
    await client.query(
      `INSERT INTO public.tenant_role_permissions (tenant_id, role, permission_key, allowed)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, role, permission_key) DO UPDATE SET allowed = EXCLUDED.allowed`,
      [tenantId, role, permissionKey, allowed]
    );
    await client.query(
      `INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, $2, 'platform.permission_updated', 'permission', $3, $4)`,
      [tenantId, ctx.user.id, permissionKey, JSON.stringify({ role, allowed })]
    );
  });
  revalidatePath(`/platform/tenants/${tenantId}`);
}

export async function upsertMasterHsnAction(input: {
  id?: string;
  code: string;
  description: string;
  category: string;
  rateRuleType: "flat" | "price_threshold";
  thresholdAmount?: number | null;
  rateBelow?: number | null;
  rateAbove?: number | null;
  defaultGstRate: number;
}) {
  await requirePlatformAdmin();
  await withPlatformTx(async (client) => {
    if (input.id) {
      await client.query(
        `UPDATE public.hsn_codes
         SET code = $1, description = $2, category = $3, rate_rule_type = $4,
             threshold_amount = $5, rate_below_threshold = $6, rate_above_threshold = $7, default_gst_rate = $8
         WHERE id = $9 AND tenant_id IS NULL`,
        [
          input.code.trim(),
          input.description.trim(),
          input.category.trim(),
          input.rateRuleType,
          input.thresholdAmount ?? null,
          input.rateBelow ?? null,
          input.rateAbove ?? null,
          input.defaultGstRate,
          input.id,
        ]
      );
    } else {
      await client.query(
        `INSERT INTO public.hsn_codes (tenant_id, code, description, category, rate_rule_type, threshold_amount, rate_below_threshold, rate_above_threshold, default_gst_rate)
         VALUES (NULL, $1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          input.code.trim(),
          input.description.trim(),
          input.category.trim(),
          input.rateRuleType,
          input.thresholdAmount ?? null,
          input.rateBelow ?? null,
          input.rateAbove ?? null,
          input.defaultGstRate,
        ]
      );
    }
  });
  revalidatePath("/platform", "layout");
}

export async function startImpersonationAction(tenantId: string, mode: "read" | "write" = "read") {
  const ctx = await requirePlatformAdmin();
  const token = await signImpersonationToken({
    tenantId,
    adminId: ctx.user.id,
    mode,
  });

  await withPlatformTx(async (client) => {
    await client.query(
      `INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, $2, 'platform.impersonation_started', 'tenant', ($1::uuid)::text, $3)`,
      [tenantId, ctx.user.id, JSON.stringify({ mode })]
    );
  });

  const cookieStore = await cookies();
  const hdrs = await headers();
  const proto = hdrs.get("x-forwarded-proto")?.split(",")[0]?.trim() ?? "http";
  cookieStore.set(IMPERSONATE_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production" && proto === "https",
    path: "/",
    maxAge: IMPERSONATE_TTL_SECONDS,
  });

  redirect("/dashboard");
}

export async function exitImpersonationAction() {
  const cookieStore = await cookies();
  cookieStore.delete(IMPERSONATE_COOKIE_NAME);
  redirect("/platform");
}

/** Saves global Super Admin Support Contact (phone, WhatsApp, email, UPI) used across Login, Lock & Billing screens. */
export async function updatePlatformSupportConfigAction(input: Partial<PlatformSupportConfig>) {
  const ctx = await requirePlatformAdmin();
  const saved = await savePlatformSupportConfig(input);
  await withPlatformTx(async (client) => {
    await client.query(
      `INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, metadata)
       VALUES (NULL, $1, 'platform.support_contact_updated', 'platform_settings', 'support_contact', $2)`,
      [ctx.user.id, JSON.stringify(saved)]
    );
  });
  revalidatePath("/platform", "layout");
  revalidatePath("/platform/tenants");
  revalidatePath("/login");
  return saved;
}

/**
 * Generates a one-time Ed25519-signed Offline Desktop Password Override code (`NXPW1...`)
 * valid for 24h so a shop owner on an offline Windows PC can reset a forgotten password immediately.
 */
export async function generateDesktopPasswordOverrideAction(input: {
  tenantId?: string | null;
  machineCode: string;
  targetIdentifier?: string | null;
  validHours?: number;
}) {
  const ctx = await requirePlatformAdmin();
  const privateKeyPem = readSigningPrivateKey();
  if (!privateKeyPem) {
    throw new Error(
      "Signing private key not found on this server. Set NEXUS_LICENSE_PRIVATE_KEY env var or run `npm run license:admin -- reset-pw --machine=NX-...`."
    );
  }
  const cleanMachine = input.machineCode.trim().toUpperCase();
  if (!cleanMachine) throw new Error("PC Machine Code is required.");

  const hours = Math.max(1, Math.min(168, Number(input.validHours ?? 24) || 24));
  const now = Date.now();
  const payload: PasswordOverridePayload = {
    v: 1,
    machineId: cleanMachine,
    targetIdentifier: input.targetIdentifier?.trim().toLowerCase() || null,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + hours * 60 * 60 * 1000).toISOString(),
    nonce: crypto.randomBytes(8).toString("hex"),
  };

  const token = signPasswordOverridePayload(payload, privateKeyPem);

  await withPlatformTx(async (client) => {
    await client.query(
      `INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, $2, 'platform.desktop_pw_override_generated', 'profile', $3, $4)`,
      [
        input.tenantId ?? null,
        ctx.user.id,
        payload.targetIdentifier ?? cleanMachine,
        JSON.stringify({ machineCode: cleanMachine, validHours: hours }),
      ]
    );
  });

  return { token, expiresAt: payload.expiresAt };
}

/**
 * Super Admin KYC review action for self-registered workspaces.
 * Approving optionally sets their starting tier, custom yearly renewal price & due date in one click.
 */
export async function reviewTenantKycAction(input: {
  tenantId: string;
  decision: "approved" | "rejected";
  tier?: TierKey;
  yearlyRenewalPrice?: number | null;
  amcRenewalDate?: string | null;
  rejectionReason?: string | null;
  /** Optional new password for the owner, assigned while approving. */
  ownerPassword?: string | null;
}) {
  const ctx = await requirePlatformAdmin();
  if (input.decision === "rejected" && !input.rejectionReason?.trim()) {
    throw new Error("Please provide a short reason so the business owner knows what to fix.");
  }

  const ownerPassword = input.decision === "approved" ? input.ownerPassword?.trim() || null : null;
  if (ownerPassword && ownerPassword.length < 8) {
    throw new Error("Password must be at least 8 characters.");
  }

  const safePrice =
    input.yearlyRenewalPrice !== undefined &&
    input.yearlyRenewalPrice !== null &&
    String(input.yearlyRenewalPrice).trim() !== ""
      ? Math.max(0, Number(input.yearlyRenewalPrice))
      : null;

  await withPlatformTx(async (client) => {
    const existing = await client.query<{ id: string; tier: TierKey }>(
      "SELECT id, tier FROM public.tenants WHERE id = $1 FOR UPDATE",
      [input.tenantId]
    );
    const t = existing.rows[0];
    if (!t) throw new Error("Workspace not found.");

    if (input.decision === "approved") {
      const nextTier = input.tier ?? t.tier;
      const meta = TIER_META[nextTier];
      await client.query(
        `UPDATE public.tenants
         SET kyc_status = 'approved',
             kyc_reviewed_at = now(),
             kyc_reviewed_by = $1,
             kyc_rejection_reason = NULL,
             tier = $2,
             max_users = GREATEST(max_users, $3),
             max_branches = GREATEST(max_branches, $4),
             yearly_renewal_price = COALESCE($5, yearly_renewal_price),
             amc_renewal_date = COALESCE($6::date, amc_renewal_date)
         WHERE id = $7`,
        [
          ctx.user.id,
          nextTier,
          meta.maxUsers,
          meta.maxBranches,
          safePrice,
          input.amcRenewalDate || null,
          input.tenantId,
        ]
      );
      if (ownerPassword) {
        await client.query(
          `UPDATE public.profiles
           SET password_hash = $1, must_change_password = true, session_version = session_version + 1,
               failed_login_count = 0, locked_until = NULL, password_set_by_admin_at = now()
           WHERE tenant_id = $2 AND role = 'owner' AND deleted_at IS NULL`,
          [hashPassword(ownerPassword), input.tenantId]
        );
      }
    } else {
      await client.query(
        `UPDATE public.tenants
         SET kyc_status = 'rejected',
             kyc_reviewed_at = now(),
             kyc_reviewed_by = $1,
             kyc_rejection_reason = $2
         WHERE id = $3`,
        [ctx.user.id, input.rejectionReason!.trim(), input.tenantId]
      );
    }

    await client.query(
      `INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, $2, $3, 'tenant', ($1::uuid)::text, $4)`,
      [
        input.tenantId,
        ctx.user.id,
        input.decision === "approved" ? "platform.kyc_approved" : "platform.kyc_rejected",
        JSON.stringify({
          decision: input.decision,
          tier: input.tier ?? t.tier,
          yearlyRenewalPrice: safePrice,
          rejectionReason: input.decision === "rejected" ? input.rejectionReason?.trim() : null,
        }),
      ]
    );
  });

  revalidatePath("/platform");
  revalidatePath("/platform/tenants");
  revalidatePath(`/platform/tenants/${input.tenantId}`);
}

/**
 * Soft-deletes a tenant user after strict confirmation text verification.
 * Immediately revokes active sessions and blocks login while preserving 100% of audit/bill history.
 * Never allows deleting Platform Super Admins.
 */
export async function deleteTenantUserAction(userId: string, confirmIdentifier: string) {
  const ctx = await requirePlatformAdmin();
  const typed = confirmIdentifier.trim().toLowerCase();
  if (!typed) {
    throw new Error("Please type the exact confirmation text shown to soft-delete this user.");
  }

  let deletedTenantId: string | null = null;

  await withPlatformTx(async (client) => {
    const res = await client.query<{
      id: string;
      tenant_id: string | null;
      is_platform_admin: boolean;
      full_name: string;
      email: string | null;
      username: string | null;
      role: string;
    }>(
      "SELECT id, tenant_id, is_platform_admin, full_name, email, username, role FROM public.profiles WHERE id = $1 FOR UPDATE",
      [userId]
    );
    const u = res.rows[0];
    if (!u) throw new Error("User not found.");
    if (u.is_platform_admin) throw new Error("Platform Super Admin accounts cannot be deleted here.");

    const expected = (u.email || u.username || u.full_name).trim().toLowerCase();
    if (typed !== expected) {
      throw new Error(`Confirmation mismatch. You must type "${u.email || u.username || u.full_name}" exactly.`);
    }

    deletedTenantId = u.tenant_id;

    await client.query(
      `UPDATE public.profiles
       SET deleted_at = now(),
           deleted_by = $1,
           is_active = false,
           session_version = session_version + 1
       WHERE id = $2`,
      [ctx.user.id, userId]
    );

    await client.query(
      `INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, $2, 'platform.user_soft_deleted', 'profile', $3, $4)`,
      [
        u.tenant_id,
        ctx.user.id,
        userId,
        JSON.stringify({ full_name: u.full_name, email: u.email, username: u.username, role: u.role }),
      ]
    );
  });

  revalidatePath("/platform");
  revalidatePath("/platform/tenants");
  revalidatePath("/platform", "layout");
  if (deletedTenantId) {
    revalidatePath(`/platform/tenants/${deletedTenantId}`);
  }
}

/** Restores a soft-deleted user account in 1 click. */
export async function restoreTenantUserAction(userId: string) {
  const ctx = await requirePlatformAdmin();
  let tenantId: string | null = null;
  await withPlatformTx(async (client) => {
    const res = await client.query<{ id: string; tenant_id: string | null; full_name: string }>(
      "SELECT id, tenant_id, full_name FROM public.profiles WHERE id = $1 FOR UPDATE",
      [userId]
    );
    const u = res.rows[0];
    if (!u) throw new Error("User not found.");
    tenantId = u.tenant_id;
    await client.query(
      `UPDATE public.profiles
       SET deleted_at = NULL, deleted_by = NULL, is_active = true
       WHERE id = $1`,
      [userId]
    );
    await client.query(
      `INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, $2, 'platform.user_restored', 'profile', $3, $4)`,
      [u.tenant_id, ctx.user.id, userId, JSON.stringify({ full_name: u.full_name })]
    );
  });
  revalidatePath("/platform/tenants");
  revalidatePath("/platform", "layout");
  if (tenantId) revalidatePath(`/platform/tenants/${tenantId}`);
}

/**
 * Soft-deletes (archives) a tenant workspace after strict slug confirmation.
 * Preserves 100% of bills, stock, customers, products & backups for 1-click recovery.
 */
export async function deleteTenantWorkspaceAction(tenantId: string, confirmSlug: string) {
  const ctx = await requirePlatformAdmin();
  const typed = confirmSlug.trim().toLowerCase();
  if (!typed) {
    throw new Error("Please type the exact workspace slug to confirm archiving this workspace.");
  }

  await withPlatformTx(async (client) => {
    const res = await client.query<{ id: string; name: string; slug: string }>(
      "SELECT id, name, slug FROM public.tenants WHERE id = $1 FOR UPDATE",
      [tenantId]
    );
    const t = res.rows[0];
    if (!t) throw new Error("Workspace not found.");
    if (typed !== t.slug.trim().toLowerCase()) {
      throw new Error(`Confirmation mismatch. You must type "${t.slug}" exactly.`);
    }

    await client.query(
      `UPDATE public.tenants
       SET deleted_at = now(), deleted_by = $1, status = 'suspended'
       WHERE id = $2`,
      [ctx.user.id, tenantId]
    );
    await client.query(
      "UPDATE public.profiles SET session_version = session_version + 1 WHERE tenant_id = $1",
      [tenantId]
    );

    await client.query(
      `INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, $2, 'platform.tenant_soft_deleted', 'tenant', ($1::uuid)::text, $3)`,
      [tenantId, ctx.user.id, JSON.stringify({ name: t.name, slug: t.slug })]
    );
  });

  revalidatePath("/platform");
  revalidatePath("/platform/tenants");
  revalidatePath(`/platform/tenants/${tenantId}`);
  revalidatePath("/platform", "layout");
}

/** Restores a soft-deleted (archived) workspace in 1 click. */
export async function restoreTenantWorkspaceAction(tenantId: string) {
  const ctx = await requirePlatformAdmin();
  await withPlatformTx(async (client) => {
    const res = await client.query<{ id: string; name: string; slug: string }>(
      "SELECT id, name, slug FROM public.tenants WHERE id = $1 FOR UPDATE",
      [tenantId]
    );
    const t = res.rows[0];
    if (!t) throw new Error("Workspace not found.");
    await client.query(
      `UPDATE public.tenants
       SET deleted_at = NULL, deleted_by = NULL, status = 'active'
       WHERE id = $1`,
      [tenantId]
    );
    await client.query(
      `INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, $2, 'platform.tenant_restored', 'tenant', ($1::uuid)::text, $3)`,
      [tenantId, ctx.user.id, JSON.stringify({ name: t.name, slug: t.slug })]
    );
  });
  revalidatePath("/platform");
  revalidatePath("/platform/tenants");
  revalidatePath(`/platform/tenants/${tenantId}`);
  revalidatePath("/platform", "layout");
}

/**
 * Records a customer renewal payment ("Mark Paid"), optionally extends their yearly
 * renewal due date (+1 year), and automatically unblocks them if paused for unpaid bills.
 */
export async function recordTenantPaymentAction(input: {
  tenantId: string;
  amount: number;
  paymentMode: "upi" | "bank_transfer" | "cash" | "card" | "other";
  paymentStatus?: "paid" | "partial";
  referenceNo?: string | null;
  notes?: string | null;
  nextDueDate?: string | null;
  unblockIfBlocked?: boolean;
}) {
  const ctx = await requirePlatformAdmin();
  const safeAmount = Number(input.amount);
  if (!Number.isFinite(safeAmount) || safeAmount < 0) {
    throw new Error("Please enter a valid payment amount.");
  }
  const nextStatus = input.paymentStatus === "partial" ? "partial" : "paid";
  const shouldUnblock = input.unblockIfBlocked !== false;

  await withPlatformTx(async (client) => {
    const tRes = await client.query<{ id: string; name: string }>(
      "SELECT id, name FROM public.tenants WHERE id = $1 FOR UPDATE",
      [input.tenantId]
    );
    if (!tRes.rows[0]) throw new Error("Workspace not found.");

    await client.query(
      `INSERT INTO public.tenant_renewal_payments
         (tenant_id, amount, payment_mode, payment_status, reference_no, notes, next_due_date, recorded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8)`,
      [
        input.tenantId,
        safeAmount,
        input.paymentMode,
        nextStatus,
        input.referenceNo?.trim() || null,
        input.notes?.trim() || null,
        input.nextDueDate || null,
        ctx.user.id,
      ]
    );

    await client.query(
      `UPDATE public.tenants
       SET payment_status = $1,
           last_paid_at = now(),
           last_paid_amount = $2,
           amc_renewal_date = COALESCE($3::date, amc_renewal_date),
           grace_until = CASE WHEN $3::date IS NULL THEN grace_until ELSE NULL END,
           status = CASE WHEN $4 AND deleted_at IS NULL THEN 'active' ELSE status END,
           access_blocked = CASE WHEN $4 THEN false ELSE access_blocked END,
           access_block_message = CASE WHEN $4 THEN NULL ELSE access_block_message END,
           access_block_amount = CASE WHEN $4 THEN NULL ELSE access_block_amount END,
           access_blocked_at = CASE WHEN $4 THEN NULL ELSE access_blocked_at END
       WHERE id = $5`,
      [nextStatus, safeAmount, input.nextDueDate || null, shouldUnblock, input.tenantId]
    );

    await client.query(
      `INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, $2, 'platform.renewal_payment_recorded', 'tenant', ($1::uuid)::text, $3)`,
      [
        input.tenantId,
        ctx.user.id,
        JSON.stringify({
          amount: safeAmount,
          mode: input.paymentMode,
          status: nextStatus,
          referenceNo: input.referenceNo?.trim() || null,
          nextDueDate: input.nextDueDate || null,
          unblocked: shouldUnblock,
        }),
      ]
    );
  });

  revalidatePath("/platform");
  revalidatePath("/platform/tenants");
  revalidatePath(`/platform/tenants/${input.tenantId}`);
  revalidatePath("/platform", "layout");
}

/** Marks a customer's renewal billing status back to Unpaid (e.g. when a new billing cycle opens). */
export async function markTenantUnpaidAction(tenantId: string) {
  const ctx = await requirePlatformAdmin();
  await withPlatformTx(async (client) => {
    await client.query(
      "UPDATE public.tenants SET payment_status = 'unpaid' WHERE id = $1",
      [tenantId]
    );
    await client.query(
      `INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, $2, 'platform.payment_marked_unpaid', 'tenant', ($1::uuid)::text, '{}'::jsonb)`,
      [tenantId, ctx.user.id]
    );
  });
  revalidatePath("/platform/tenants");
  revalidatePath(`/platform/tenants/${tenantId}`);
  revalidatePath("/platform", "layout");
}
