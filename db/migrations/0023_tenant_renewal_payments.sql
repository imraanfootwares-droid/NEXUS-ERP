-- Migration 0023: Super Admin customer renewal payment tracking ("Mark Paid" + payment history ledger)

ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS payment_status TEXT NOT NULL DEFAULT 'unpaid'
    CHECK (payment_status IN ('paid', 'unpaid', 'partial')),
  ADD COLUMN IF NOT EXISTS last_paid_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_paid_amount NUMERIC(12, 2);

CREATE TABLE IF NOT EXISTS public.tenant_renewal_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  amount NUMERIC(12, 2) NOT NULL CHECK (amount >= 0),
  payment_mode TEXT NOT NULL DEFAULT 'upi'
    CHECK (payment_mode IN ('upi', 'bank_transfer', 'cash', 'card', 'other')),
  payment_status TEXT NOT NULL DEFAULT 'paid'
    CHECK (payment_status IN ('paid', 'partial')),
  reference_no TEXT,
  notes TEXT,
  next_due_date DATE,
  paid_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  recorded_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_tenant_renewal_payments_tenant
  ON public.tenant_renewal_payments (tenant_id, paid_at DESC);
