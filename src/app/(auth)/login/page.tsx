"use client";

import React, { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Check, Copy, Crown, GitBranch, KeyRound, Phone, Server, Store, UserRound, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { ActivationKeyLink } from "@/components/licensing/activation-key-link";
import { AuthField, AuthSplitLayout, Spinner } from "@/components/auth/auth-split-layout";
import { Form } from "@/components/ui/primitives";

type ViewMode = "login" | "reset";

const PORTALS = [
  {
    id: "super",
    label: "Super Admin",
    icon: Crown,
    title: "Super Admin",
    lead: "Full control of every business, plan, tier and person on Nexus ERP.",
    placeholder: "Super admin email or username",
  },
  {
    id: "platform",
    label: "Platform",
    icon: Server,
    title: "Platform Admin",
    lead: "Manage workspaces, infrastructure, roles and support requests.",
    placeholder: "Platform admin email or username",
  },
  {
    id: "owner",
    label: "Owner",
    icon: Store,
    title: "Business Owner",
    lead: "Run your whole business: branches, stock, billing, GST and reports.",
    placeholder: "owner@company.in",
  },
  {
    id: "branch",
    label: "Branch",
    icon: GitBranch,
    title: "Branch Admin",
    lead: "Manage your branch's sales, stock, transfers and daily closing.",
    placeholder: "business-slug/username",
  },
  {
    id: "staff",
    label: "Staff",
    icon: UserRound,
    title: "Staff",
    lead: "Open the counter, create bills and keep stock moving.",
    placeholder: "business-slug/username",
  },
] as const satisfies ReadonlyArray<{
  id: string;
  label: string;
  icon: LucideIcon;
  title: string;
  lead: string;
  placeholder: string;
}>;

type PortalId = (typeof PORTALS)[number]["id"];

export default function LoginPage() {
  // useSearchParams needs a Suspense boundary for this page to prerender.
  return (
    <Suspense fallback={null}>
      <LoginView />
    </Suspense>
  );
}

function LoginView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [portalId, setPortalId] = useState<PortalId>(() => {
    const requested = PORTALS.find((x) => x.id === searchParams.get("portal"));
    if (requested) return requested.id;
    return searchParams.get("next")?.startsWith("/platform") ? "super" : "owner";
  });
  const portal = PORTALS.find((x) => x.id === portalId)!;
  const choosePortal = (id: PortalId) => {
    setPortalId(id);
    setError("");
    window.history.replaceState(null, "", `/login?portal=${id}`);
  };
  const [view, setView] = useState<ViewMode>("login");
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const [resetIdent, setResetIdent] = useState("");
  const [resetNote, setResetNote] = useState("");
  const [resetBusy, setResetBusy] = useState(false);
  const [resetDone, setResetDone] = useState(false);

  const [supportInfo, setSupportInfo] = useState<{
    desktop: boolean;
    machineCode: string | null;
    contactLine: string | null;
  } | null>(null);
  // The Windows app is for shop people only; the Super Admin lives on the web.
  const portals = PORTALS.filter((x) => !supportInfo?.desktop || (x.id !== "super" && x.id !== "platform"));
  if (supportInfo?.desktop && (portalId === "super" || portalId === "platform")) setPortalId("owner");
  const [copiedMc, setCopiedMc] = useState(false);
  const [overrideCode, setOverrideCode] = useState("");
  const [overrideIdent, setOverrideIdent] = useState("");
  const [overrideNewPw, setOverrideNewPw] = useState("");
  const [overrideBusy, setOverrideBusy] = useState(false);
  const [overrideSuccess, setOverrideSuccess] = useState("");

  useEffect(() => {
    let active = true;
    fetch("/api/public/support", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (active && data) {
          setSupportInfo({
            desktop: Boolean(data.desktop),
            machineCode: data.machineCode ?? null,
            contactLine: data.contactLine ?? null,
          });
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const handleDesktopOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setOverrideSuccess("");
    if (overrideNewPw.length < 8) {
      setError("New password must be at least 8 characters.");
      return;
    }
    setOverrideBusy(true);
    try {
      const res = await fetch("/api/auth", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "desktop_override_password",
          overrideCode: overrideCode.trim(),
          identifier: overrideIdent.trim(),
          newPassword: overrideNewPw,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        const msg = data.error || "Could not apply password override code.";
        setError(msg);
        toast.error(msg);
        return;
      }
      const msg = data.message || "Password reset! You can now sign in.";
      setOverrideSuccess(msg);
      toast.success(msg);
      setIdentifier(overrideIdent.trim());
      setOverrideCode("");
      setOverrideNewPw("");
    } catch {
      setError("Failed to apply override code.");
    } finally {
      setOverrideBusy(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier, password }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.suspended) {
          router.push("/suspended");
          return;
        }
        const msg = data.error || "Sign in failed";
        setError(msg);
        toast.error(msg);
        return;
      }
      toast.success("Signed in");
      router.push(data.redirectTo || "/dashboard");
      router.refresh();
    } catch {
      const msg = "Network error while signing in";
      setError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleResetRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setResetBusy(true);
    try {
      const res = await fetch("/api/auth", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "request_reset",
          identifier: resetIdent,
          note: resetNote || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Could not submit reset request.");
        return;
      }
      toast.success(data.message || "Request submitted.");
      setResetDone(true);
    } catch {
      setError("Could not submit reset request.");
      toast.error("Could not submit reset request.");
    } finally {
      setResetBusy(false);
    }
  };

  const panel =
    view === "reset"
      ? {
          title: "Reset your password",
          lead: "Three quick steps to notify your workspace administrator.",
          steps: [
            { label: "Enter your username" },
            { label: "Notify admin" },
            { label: "Sign back in" },
          ],
          active: resetDone ? 1 : 0,
        }
      : {
          title: portal.title,
          lead: portal.lead,
          steps: [
            { label: "Enter your credentials" },
            { label: "Verify workspace" },
            { label: "Open Nexus ERP" },
          ],
          active: identifier.trim().length > 0 && password.length > 0 ? 1 : 0,
        };

  return (
    <AuthSplitLayout
      tone="vendor"
      portal={portalId}
      title={panel.title}
      lead={panel.lead}
      steps={panel.steps}
      activeStep={panel.active}
      backHref="/"
      backLabel="Back to home"
      footerLinks={[
        { label: "Sign Up", href: "/signup" },
        { label: "Terms & Privacy", href: "/legal" },
        { label: "Home", href: "/" },
      ]}
    >
      {view === "reset" ? (
        <>
          <h1 className="as-heading">Reset Password</h1>
          <p className="as-sub">
            {supportInfo?.desktop
              ? "Call or WhatsApp your Super Admin with your PC Machine Code to get a 1-time Password Override Code (works 100% offline)."
              : "Submit a reset request or contact your Super Admin to override your password immediately."}
          </p>

          {supportInfo?.contactLine ? (
            <div className="as-alert as-alert--info" style={{ marginBottom: 14 }}>
              <div className="as-alert__title" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <Phone size={14} /> Super Admin Support Contact
              </div>
              <div style={{ fontWeight: 600 }}>{supportInfo.contactLine}</div>
            </div>
          ) : null}

          {supportInfo?.desktop && supportInfo.machineCode ? (
            <div
              className="as-alert"
              style={{
                background: "rgba(255,255,255,0.06)",
                borderColor: "rgba(255,255,255,0.16)",
                color: "#f4f4f5",
                marginBottom: 14,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <div>
                  <div style={{ fontSize: 11, opacity: 0.7, textTransform: "uppercase", letterSpacing: "0.05em" }}>
                    Your PC Machine Code (share with Super Admin)
                  </div>
                  <div style={{ fontFamily: "monospace", fontSize: 14, fontWeight: 700, marginTop: 2 }}>
                    {supportInfo.machineCode}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(supportInfo.machineCode ?? "");
                    setCopiedMc(true);
                    setTimeout(() => setCopiedMc(false), 2000);
                  }}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    padding: "6px 10px",
                    borderRadius: 8,
                    border: "1px solid rgba(255,255,255,0.2)",
                    background: "rgba(255,255,255,0.08)",
                    color: "#fff",
                    fontSize: 12,
                    cursor: "pointer",
                  }}
                >
                  {copiedMc ? <Check size={13} /> : <Copy size={13} />}
                  {copiedMc ? "Copied" : "Copy"}
                </button>
              </div>
            </div>
          ) : null}

          {error ? <div className="as-alert">{error}</div> : null}
          {overrideSuccess ? (
            <div className="as-alert as-alert--info">
              <div className="as-alert__title">Password Overridden</div>
              {overrideSuccess}
            </div>
          ) : null}
          {resetDone ? (
            <div className="as-alert as-alert--info">
              <div className="as-alert__title">Request Submitted</div>
              If the account exists, your administrator has been notified.
            </div>
          ) : null}

          {supportInfo?.desktop ? (
            <Form onSubmit={handleDesktopOverride}>
              <AuthField
                label="Account Email or Username"
                name="overrideIdent"
                value={overrideIdent}
                onChange={(e) => setOverrideIdent(e.target.value)}
                placeholder="e.g. owner@shop.in or staff_user"
                required
              />
              <AuthField
                label="Super Admin Override Code (NXPW1...)"
                name="overrideCode"
                value={overrideCode}
                onChange={(e) => setOverrideCode(e.target.value)}
                placeholder="Paste NXPW1... code from Super Admin"
                required
              />
              <AuthField
                label="New Password (min 8 chars)"
                type="password"
                name="overrideNewPw"
                value={overrideNewPw}
                onChange={(e) => setOverrideNewPw(e.target.value)}
                placeholder="Enter your new password"
                required
              />
              <button type="submit" disabled={overrideBusy} className="as-btn as-btn--primary">
                {overrideBusy ? (
                  <>
                    <Spinner /> Verifying Code...
                  </>
                ) : (
                  <>
                    <KeyRound size={15} /> Reset Password Offline
                  </>
                )}
              </button>
            </Form>
          ) : (
            <Form onSubmit={handleResetRequest}>
              <AuthField
                label="Email or Staff Username"
                name="resetIdent"
                value={resetIdent}
                onChange={(e) => setResetIdent(e.target.value)}
                placeholder="e.g. chn_staff or owner@company.in"
                required
              />
              <AuthField
                label="Note"
                optional="(optional)"
                name="resetNote"
                value={resetNote}
                onChange={(e) => setResetNote(e.target.value)}
                placeholder="Reason for reset"
              />
              <button type="submit" disabled={resetBusy} className="as-btn as-btn--primary">
                {resetBusy ? (
                  <>
                    <Spinner /> Submitting...
                  </>
                ) : (
                  "Notify Administrator"
                )}
              </button>
            </Form>
          )}

          <div className="as-alt">
            <button
              type="button"
              onClick={() => {
                setView("login");
                setError("");
                setResetDone(false);
                setOverrideSuccess("");
              }}
              className="as-btn as-btn--ghost as-btn--stacked"
            >
              <span className="as-btn__cap">Remembered your password?</span>
              <span className="as-btn__label">Back to Log In</span>
            </button>
          </div>
        </>
      ) : (
        <>
          <h1 className="as-heading">{portal.title} Login</h1>
          <p className="as-sub">Choose your login type, then enter your details.</p>

          <div
            className="as-portals"
            role="radiogroup"
            aria-label="Login type"
            style={{ gridTemplateColumns: `repeat(${portals.length}, minmax(0, 1fr))` }}
          >
            {portals.map((x) => {
              const Icon = x.icon;
              return (
                <button
                  key={x.id}
                  type="button"
                  role="radio"
                  aria-checked={x.id === portalId}
                  data-portal-option={x.id}
                  onClick={() => choosePortal(x.id)}
                  className="as-portal"
                >
                  <Icon aria-hidden="true" />
                  <span>{x.label}</span>
                </button>
              );
            })}
          </div>

          {error ? <div className="as-alert">{error}</div> : null}

          <Form onSubmit={handleLogin}>
            <AuthField
              label="Email or Staff Username"
              name="identifier"
              autoComplete="username"
              value={identifier}
              onChange={(e) => {
                setIdentifier(e.target.value);
                setError("");
              }}
              placeholder={portal.placeholder}
              required
            />

            <AuthField
              label="Password"
              name="password"
              autoComplete="current-password"
              revealable
              revealed={showPassword}
              onToggleReveal={() => setShowPassword((v) => !v)}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setError("");
              }}
              placeholder="Enter your password"
              required
            />

            <div style={{ display: "flex", justifyContent: "flex-end", margin: "-4px 0 20px" }}>
              <button
                type="button"
                onClick={() => {
                  setView("reset");
                  setError("");
                }}
                className="as-link"
              >
                Forgot password?
              </button>
            </div>

            <button type="submit" disabled={loading} className="as-btn as-btn--primary">
              {loading ? (
                <>
                  <Spinner /> Authenticating...
                </>
              ) : (
                "Log In"
              )}
            </button>
            <div style={{ textAlign: "center", marginTop: 10 }}>
              <ActivationKeyLink desktop={Boolean(supportInfo?.desktop)} />
            </div>
          </Form>

          <div className="as-alt">
            <Link href="/signup" className="as-btn as-btn--ghost as-btn--stacked">
              <span className="as-btn__cap">Don&apos;t have an account?</span>
              <span className="as-btn__label">Sign up</span>
            </Link>
          </div>
        </>
      )}
    </AuthSplitLayout>
  );
}
