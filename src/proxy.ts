import { NextResponse, type NextRequest } from "next/server";
import {
  IMPERSONATE_COOKIE_NAME,
  PLATFORM_SESSION_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  signSessionToken,
  verifySessionToken,
} from "@/lib/auth/crypto";
import { DEV_ROLE_COOKIE, isDevPreviewAllowed, parseDevPreviewRole } from "@/lib/dev/preview";
import { env, isDesktopMode } from "@/lib/env";
import { readCloudLink } from "@/lib/licensing/cloud-link-file";
import { getDesktopLicenseStatus } from "@/lib/licensing/store";

/** Pages a brand-new Windows app may open before the Super Admin has approved it. */
const DESKTOP_ONBOARDING_PAGES = new Set(["/", "/landing.html", "/signup", "/login", "/features", "/kyc-pending"]);

const isLegalPath = (pathname: string) => pathname === "/legal" || pathname.startsWith("/legal/");

function redirectTo(request: NextRequest, pathname: string) {
  const url = request.nextUrl.clone();
  url.pathname = pathname;
  url.search = "";
  return NextResponse.redirect(url);
}

/** Rules that apply only inside the Windows app. Returns null to continue normally. */
function desktopGate(request: NextRequest): NextResponse | null {
  const { pathname } = request.nextUrl;
  const isApi = pathname.startsWith("/api/");

  // The Super Admin console and its server routes live on the web app only.
  if (pathname.startsWith("/api/platform") || pathname.startsWith("/api/desktop-cloud")) {
    return NextResponse.json({ error: "Available on the Nexus ERP web app only." }, { status: 404 });
  }
  if (pathname === "/platform" || pathname.startsWith("/platform/")) return redirectTo(request, "/start");

  // So do the online shop and its enquiry form. The PDF catalogue download stays.
  if (pathname === "/api/public/storefront-enquiry") {
    return NextResponse.json({ error: "Available on the Nexus ERP web app only." }, { status: 404 });
  }
  if (pathname === "/s" || pathname.startsWith("/s/")) return redirectTo(request, "/start");

  const isExempt =
    pathname.startsWith("/_next") ||
    // Terms and policies can always be read, even on a locked PC.
    isLegalPath(pathname) ||
    pathname === "/license-lock" ||
    pathname === "/desktop-recovery" ||
    pathname.startsWith("/api/desktop/") ||
    pathname.startsWith("/api/local-storage/") ||
    pathname === "/manifest.json" ||
    pathname === "/sw.js" ||
    pathname === "/icon.svg" ||
    pathname === "/apple-touch-icon.png" ||
    (pathname === "/api/auth" && request.method === "DELETE");
  if (isExempt) return null;

  const lic = getDesktopLicenseStatus();
  const notActivatedYet = Boolean(lic?.locked && lic.reason === "no_license");

  if (lic?.locked && !notActivatedYet) {
    if (isApi) {
      return NextResponse.json(
        { error: lic.message || "Desktop license is locked.", reason: lic.reason },
        { status: 402 }
      );
    }
    return redirectTo(request, "/license-lock");
  }

  // Where the app opens: dashboard when signed in, sign-in once set up, landing page when new.
  if (pathname === "/start") {
    if (request.cookies.get(SESSION_COOKIE_NAME)?.value) return redirectTo(request, "/dashboard");
    return redirectTo(request, !notActivatedYet || readCloudLink() ? "/login" : "/");
  }

  if (notActivatedYet) {
    const allowed =
      DESKTOP_ONBOARDING_PAGES.has(pathname) ||
      pathname === "/api/auth" ||
      pathname.startsWith("/api/auth/") ||
      pathname.startsWith("/api/public/");
    if (!allowed) {
      if (isApi) {
        return NextResponse.json({ error: lic!.message, reason: lic!.reason }, { status: 402 });
      }
      return redirectTo(request, "/license-lock");
    }
  }
  return null;
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (isDesktopMode()) {
    const gated = desktopGate(request);
    if (gated) return gated;
  } else if (pathname === "/start") {
    return redirectTo(request, "/dashboard");
  }

  const host = (request.headers.get("host") || "").toLowerCase().split(":")[0];
  const appDomain = (env.NEXT_PUBLIC_APP_DOMAIN || "localhost").toLowerCase().split(":")[0];

  // Skip static assets & internal Next routes
  if (
    pathname.startsWith("/_next") ||
    pathname.startsWith("/api") ||
    pathname === "/manifest.json" ||
    pathname === "/sw.js" ||
    pathname === "/icon.svg"
  ) {
    return NextResponse.next();
  }

  // Custom client domain rewrite (e.g. imraanfootwear.in -> /s/imraanfootwear.in)
  const isPlatformHost =
    host === appDomain ||
    host === "localhost" ||
    host === "127.0.0.1" ||
    host.endsWith(".workers.dev");

  if (!isPlatformHost && !isLegalPath(pathname) && !pathname.startsWith("/s/") && !pathname.startsWith("/dashboard") && !pathname.startsWith("/login") && !pathname.startsWith("/signup")) {
    const rewriteUrl = request.nextUrl.clone();
    rewriteUrl.pathname = `/s/${host}${pathname === "/" ? "" : pathname}`;
    return NextResponse.rewrite(rewriteUrl);
  }

  // Route protection for /dashboard and /platform (except /platform/setup)
  // Only the console itself: "/platform.webmanifest" is a public file.
  const isPlatformRoute =
    (pathname === "/platform" || pathname.startsWith("/platform/")) && !pathname.startsWith("/platform/setup");
  const isDashboardRoute = pathname.startsWith("/dashboard");

  if (isDashboardRoute || isPlatformRoute) {
    const reqHeaders = new Headers(request.headers);
    reqHeaders.set("x-nexus-scope", isPlatformRoute ? "platform" : "tenant");

    // Allow dev-only preview cookie to inspect all role UIs without a live backend
    if (isDevPreviewAllowed()) {
      const devRole = parseDevPreviewRole(request.cookies.get(DEV_ROLE_COOKIE)?.value);
      if (devRole) {
        if (isPlatformRoute && devRole !== "platform_admin") {
          const dashUrl = request.nextUrl.clone();
          dashUrl.pathname = "/dashboard";
          return NextResponse.redirect(dashUrl);
        }
        return NextResponse.next({ request: { headers: reqHeaders } });
      }
    }

    let cookieName = isPlatformRoute ? PLATFORM_SESSION_COOKIE_NAME : SESSION_COOKIE_NAME;
    let token = request.cookies.get(cookieName)?.value;

    // Support Super Admin impersonation into /dashboard without requiring a tenant login cookie
    if (isDashboardRoute && !token && request.cookies.get(IMPERSONATE_COOKIE_NAME)?.value) {
      cookieName = PLATFORM_SESSION_COOKIE_NAME;
      token = request.cookies.get(PLATFORM_SESSION_COOKIE_NAME)?.value;
    }

    if (!token) {
      const loginUrl = request.nextUrl.clone();
      loginUrl.pathname = "/login";
      if (isPlatformRoute) loginUrl.searchParams.set("portal", "super");
      loginUrl.searchParams.set("next", pathname);
      return NextResponse.redirect(loginUrl);
    }

    const session = await verifySessionToken(token);
    if (!session) {
      const loginUrl = request.nextUrl.clone();
      loginUrl.pathname = "/login";
      if (isPlatformRoute) loginUrl.searchParams.set("portal", "super");
      return NextResponse.redirect(loginUrl);
    }

    if (isPlatformRoute && !session.pa) {
      const loginUrl = request.nextUrl.clone();
      loginUrl.pathname = "/login";
      loginUrl.searchParams.set("portal", "super");
      return NextResponse.redirect(loginUrl);
    }

    // Sliding 12h JWT refresh when < 6h remain
    const nowSec = Math.floor(Date.now() / 1000);
    if (session.exp && session.exp - nowSec < 6 * 3600) {
      const refreshed = await signSessionToken({
        sub: session.sub,
        tid: session.tid,
        role: session.role,
        pa: session.pa,
        sv: session.sv,
      });
      const res = NextResponse.next({ request: { headers: reqHeaders } });
      const proto =
        request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ??
        request.nextUrl.protocol.replace(":", "");
      res.cookies.set(cookieName, refreshed, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production" && proto === "https",
        path: "/",
        maxAge: SESSION_TTL_SECONDS,
      });
      return res;
    }

    return NextResponse.next({ request: { headers: reqHeaders } });
  }

  return NextResponse.next();
}

export const config = {
  // The backup route is left out so that a large backup file arrives whole (the proxy
  // keeps only the first part of a long upload). The route checks the caller itself.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|api/desktop/backup).*)"],
};
