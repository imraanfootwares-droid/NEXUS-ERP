-- Migration 0022: Super Admin KYC Approval gate for self-signup workspaces.
-- Existing & Super Admin-provisioned tenants default to 'approved';
-- Cloud self-signups start as 'pending' until Super Admin reviews and approves.

ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS kyc_status TEXT NOT NULL DEFAULT 'approved'
    CHECK (kyc_status IN ('pending', 'approved', 'rejected')),
  ADD COLUMN IF NOT EXISTS kyc_phone TEXT,
  ADD COLUMN IF NOT EXISTS kyc_gstin TEXT,
  ADD COLUMN IF NOT EXISTS kyc_address TEXT,
  ADD COLUMN IF NOT EXISTS kyc_submitted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS kyc_reviewed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS kyc_reviewed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS kyc_rejection_reason TEXT;

CREATE INDEX IF NOT EXISTS idx_tenants_kyc_status ON public.tenants (kyc_status);
