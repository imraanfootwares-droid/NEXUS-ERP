"use client";

import React, { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { toast } from "sonner";
import { Form, Select } from "@/components/ui/primitives";
import { ActivationKeyLink } from "@/components/licensing/activation-key-link";
import { ConsentCheckbox } from "@/components/legal/consent-checkbox";
import { LEGAL_VERSION, isLegalReady } from "@/lib/legal/operator";
import { AuthField, AuthSplitLayout, Spinner } from "@/components/auth/auth-split-layout";
import { VERTICAL_PRESETS } from "@/lib/catalog/verticals";
import type { VerticalKey } from "@/types/database";

export default function SignUpPage() {
  return (
    <Suspense fallback={null}>
      <SignUpView />
    </Suspense>
  );
}

function SignUpView() {
  const router = useRouter();
  const requestedVertical = useSearchParams().get("vertical") ?? "";
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [agreed, setAgreed] = useState(false);

  const [form, setForm] = useState({
    businessName: "",
    verticalKey: (requestedVertical in VERTICAL_PRESETS ? requestedVertical : "footwear") as VerticalKey,
    fullName: "",
    email: "",
    phone: "",
    gstin: "",
    address: "",
    password: "",
    confirmPassword: "",
  });

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const { name, value } = e.target;
    setForm((prev) => ({ ...prev, [name]: value }));
    setError("");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");

    if (form.password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (form.password !== form.confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    if (isLegalReady() && !agreed) {
      setError("Please accept the terms to continue.");
      return;
    }

    setLoading(true);
    try {
      const res = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          businessName: form.businessName,
          verticalKey: form.verticalKey,
          fullName: form.fullName,
          email: form.email,
          phone: form.phone,
          gstin: form.gstin || undefined,
          address: form.address,
          password: form.password,
          acceptedTerms: agreed ? LEGAL_VERSION : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Could not create workspace.");
        toast.error(data.error || "Could not create workspace.");
        return;
      }
      toast.success(data.message || "Workspace created! Welcome to Nexus ERP.");
      router.push(data.redirectTo || "/dashboard");
      router.refresh();
    } catch {
      setError("Network error while creating workspace.");
      toast.error("Network error while creating workspace.");
    } finally {
      setLoading(false);
    }
  };

  const step1Done = form.businessName.trim().length > 1;
  const activeStep = step1Done ? 1 : 0;

  return (
    <AuthSplitLayout
      tone="vendor"
      title="Get Started with Us"
      lead="Complete these easy steps to register your business workspace on Nexus ERP."
      steps={[
        { label: "Business details" },
        { label: "Owner account" },
        { label: "Launch workspace" },
      ]}
      activeStep={activeStep}
      backHref="/"
      backLabel="Back to home"
      footerLinks={[
        { label: "Sign In", href: "/login" },
        { label: "Terms & Privacy", href: "/legal" },
        { label: "Home", href: "/" },
      ]}
    >
      <h1 className="as-heading">Sign Up Account</h1>
      <p className="as-sub">Create your business workspace and owner account.</p>

      {error ? <div className="as-alert">{error}</div> : null}

      <Form onSubmit={handleSubmit}>
        <AuthField
          label="Business Name"
          name="businessName"
          value={form.businessName}
          onChange={handleChange}
          placeholder="eg. Imraan Footwear"
          required
        />

        <div className="as-field">
          <label className="as-label" htmlFor="as-verticalKey">
            Industry Vertical
          </label>
          <Select
            tone="dark"
            id="as-verticalKey"
            name="verticalKey"
            value={form.verticalKey}
            onChange={handleChange}
            className="!min-h-[44px] !text-sm"
          >
            {Object.entries(VERTICAL_PRESETS).map(([key, preset]) => (
              <option key={key} value={key}>
                {preset.name}
              </option>
            ))}
          </Select>
        </div>

        <div className="as-row">
          <AuthField
            label="Full Name"
            name="fullName"
            autoComplete="name"
            value={form.fullName}
            onChange={handleChange}
            placeholder="eg. Mohammad Imraan"
            required
          />
          <AuthField
            label="Email"
            type="email"
            name="email"
            autoComplete="email"
            value={form.email}
            onChange={handleChange}
            placeholder="eg. owner@company.in"
            required
          />
        </div>

        <div className="as-row">
          <AuthField
            label="Phone / WhatsApp (for KYC)"
            type="tel"
            name="phone"
            autoComplete="tel"
            value={form.phone}
            onChange={handleChange}
            placeholder="eg. +91 98765 43210"
            required
          />
          <AuthField
            label="GSTIN / PAN / Reg. No."
            optional="(optional)"
            name="gstin"
            value={form.gstin}
            onChange={handleChange}
            placeholder="eg. 27ABCDE1234F1Z5"
          />
        </div>

        <AuthField
          label="Business Address / City (for KYC)"
          name="address"
          value={form.address}
          onChange={handleChange}
          placeholder="eg. Shop 14, MG Road, Pune"
          required
        />

        <div className="as-row">
          <AuthField
            label="Password"
            name="password"
            autoComplete="new-password"
            revealable
            revealed={showPassword}
            onToggleReveal={() => setShowPassword((v) => !v)}
            value={form.password}
            onChange={handleChange}
            placeholder="Min 8 characters"
            required
          />
          <AuthField
            label="Confirm Password"
            name="confirmPassword"
            autoComplete="new-password"
            revealable
            revealed={showConfirm}
            onToggleReveal={() => setShowConfirm((v) => !v)}
            value={form.confirmPassword}
            onChange={handleChange}
            placeholder="Repeat password"
            required
          />
        </div>

        {isLegalReady() ? <ConsentCheckbox checked={agreed} onChange={setAgreed} tone="dark" /> : null}

        <button type="submit" disabled={loading} className="as-btn as-btn--primary" style={{ marginTop: 8 }}>
          {loading ? (
            <>
              <Spinner /> Creating workspace...
            </>
          ) : (
            "Sign Up"
          )}
        </button>
        <div style={{ textAlign: "center", marginTop: 10 }}>
          <ActivationKeyLink />
        </div>

        <div className="as-alt">
          <Link href="/login" className="as-btn as-btn--ghost as-btn--stacked">
            <span className="as-btn__cap">Already have an account?</span>
            <span className="as-btn__label">Log in</span>
          </Link>
        </div>
      </Form>
    </AuthSplitLayout>
  );
}
