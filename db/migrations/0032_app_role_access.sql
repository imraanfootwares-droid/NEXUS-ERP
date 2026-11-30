-- ==============================================================================
-- Nexus ERP — 0032_app_role_access.sql
-- Lets the web app sign in to the database as the restricted role nexus_app,
-- so that row level security separates one business from another. Nothing here
-- changes how the app behaves while it still signs in as the database owner.
-- ==============================================================================

-- 1) Deletes the app performs: editing, deleting and reverting purchase bills,
--    and trimming old bill versions.
GRANT DELETE ON
  public.bill_revisions,
  public.purchase_orders,
  public.purchase_items,
  public.supplier_payments
TO nexus_app;

-- 2) Renewal payments (0023) had no grant and no row level security. Only the
--    Super Admin's screens record and read them.
ALTER TABLE public.tenant_renewal_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_renewal_payments FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_renewal_payments_platform ON public.tenant_renewal_payments;
CREATE POLICY tenant_renewal_payments_platform ON public.tenant_renewal_payments
  USING (public.is_platform_admin())
  WITH CHECK (public.is_platform_admin());

GRANT SELECT, INSERT ON public.tenant_renewal_payments TO nexus_app;

-- 3) The Trash policy (0019) read app.current_tenant_id, which the app never
--    sets, so a business could not see or add its own deleted bills.
ALTER TABLE public.trash_items FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS trash_items_tenant_isolation ON public.trash_items;
CREATE POLICY trash_items_tenant_isolation ON public.trash_items
  USING (public.is_platform_admin() OR tenant_id = public.current_tenant_id())
  WITH CHECK (public.is_platform_admin() OR tenant_id = public.current_tenant_id());
