import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  hashPassword,
  isSameOriginRequest,
  signSessionToken,
} from "@/lib/auth/crypto";
import { TIER_META } from "@/lib/constants/saas";
import { withPlatformTx } from "@/lib/db";
import { isConfigured, isDesktopMode } from "@/lib/env";
import {
  CloudRequestError,
  getCloudBaseUrl,
  localTenantExists,
  registerWithCloud,
} from "@/lib/licensing/cloud-link";
import { getDesktopLicenseStatus } from "@/lib/licensing/store";
import { recordAcceptance } from "@/lib/legal/acceptance";
import { LEGAL_VERSION, isLegalReady } from "@/lib/legal/operator";
import { provisionSignupWorkspace } from "@/lib/tenants/provision-signup";

export const runtime = "nodejs";

const signupSchema = z.object({
  businessName: z.string().min(2).max(120),
  verticalKey: z.enum(["footwear", "apparel", "electronics", "fmcg", "hardware"]),
  fullName: z.string().min(2).max(120),
  email: z.string().email(),
  password: z.string().min(8),
  phone: z.string().trim().max(30).optional(),
  gstin: z.string().trim().max(30).optional(),
  address: z.string().trim().max(300).optional(),
  /** Version of the terms the person ticked. */
  acceptedTerms: z.string().max(20).optional(),
});

export async function POST(request: NextRequest) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Cross-origin request blocked." }, { status: 403 });
  }
  if (!isConfigured.db) {
    return NextResponse.json({ error: "Database is not configured yet." }, { status: 503 });
  }

  try {
    const body = await request.json();
    const parsed = signupSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || "Please fill in all required fields." },
        { status: 400 }
      );
    }

    const input = parsed.data;
    if (isLegalReady() && input.acceptedTerms !== LEGAL_VERSION) {
      return NextResponse.json(
        { error: "Please accept the Terms of Service, Privacy Policy and Refund Policy to continue." },
        { status: 400 }
      );
    }
    const desktop = isDesktopMode();
    const desktopLic = getDesktopLicenseStatus();
    // A PC that already holds a valid activation key was approved by the Super Admin.
    const activated = Boolean(desktopLic && !desktopLic.locked);
    // Web sign-ups, and new Windows app sign-ups, wait for Super Admin approval.
    const needsApproval = !activated;
    const kycPhone = input.phone?.trim() || null;
    const kycGstin = input.gstin?.trim().toUpperCase() || null;
    const kycAddress = input.address?.trim() || null;

    if (needsApproval && (!kycPhone || kycPhone.replace(/\D/g, "").length < 8)) {
      return NextResponse.json(
        { error: "Please enter a valid Phone / WhatsApp number for KYC verification." },
        { status: 400 }
      );
    }

    if (desktop) {
      if (await localTenantExists()) {
        return NextResponse.json(
          { error: "This PC already has a business account. Please sign in instead." },
          { status: 400 }
        );
      }
      if (needsApproval) {
        if (!getCloudBaseUrl()) {
          return NextResponse.json(
            { error: "Enter your activation key first. Open the Activation screen to continue." },
            { status: 400 }
          );
        }
        // Register with the Super Admin before creating anything on this PC.
        await registerWithCloud({
          businessName: input.businessName.trim(),
          verticalKey: input.verticalKey,
          fullName: input.fullName.trim(),
          email: input.email.trim(),
          password: input.password,
          phone: kycPhone!,
          gstin: kycGstin ?? undefined,
          address: kycAddress ?? undefined,
          acceptedTerms: input.acceptedTerms,
        });
      }
    }

    const tier = activated ? desktopLic!.tier : "tier_1";
    const meta = TIER_META[tier];
    const kycStatus = needsApproval ? "pending" : "approved";

    const result = await withPlatformTx(async (client) => {
      const created = await provisionSignupWorkspace(client, {
        businessName: input.businessName,
        verticalKey: input.verticalKey,
        ownerName: input.fullName,
        email: input.email,
        passwordHash: hashPassword(input.password),
        phone: kycPhone,
        gstin: kycGstin,
        address: kycAddress,
        appChannel: desktop ? "desktop" : "web",
        kycStatus,
        tier,
        featureOverrides: desktopLic?.featureOverrides ?? {},
        maxUsers: desktopLic?.maxUsers ?? meta.maxUsers,
        maxBranches: desktopLic?.maxBranches ?? meta.maxBranches,
        maxStorageMb: desktopLic?.maxStorageMb ?? 1024,
      });
      if (isLegalReady()) {
        await recordAcceptance(client, {
          tenantId: created.tenantId,
          userId: created.userId,
          via: desktop ? "windows_app" : "signup",
          ip: request.headers.get("cf-connecting-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0]?.trim(),
          userAgent: request.headers.get("user-agent"),
        });
      }
      return created;
    });

    const token = await signSessionToken({
      sub: result.userId,
      tid: result.tenantId,
      role: "owner",
      pa: false,
      sv: 1,
    });

    const res = NextResponse.json({
      ok: true,
      kycPending: kycStatus === "pending",
      redirectTo: kycStatus === "pending" ? "/kyc-pending" : "/dashboard",
      message:
        kycStatus === "pending"
          ? "Registered! Your account is waiting for administrator approval."
          : "Workspace created! Welcome to Nexus ERP.",
    });
    const proto =
      request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ??
      request.nextUrl.protocol.replace(":", "");
    res.cookies.set(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production" && proto === "https",
      path: "/",
      maxAge: SESSION_TTL_SECONDS,
    });
    return res;
  } catch (err) {
    const status = err instanceof CloudRequestError && err.offline ? 503 : 400;
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Signup failed." },
      { status }
    );
  }
}
