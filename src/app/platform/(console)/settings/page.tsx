import { HsnManager } from "@/components/platform/hsn-manager";
import { SupportSettings, type AccessHistoryRow } from "@/components/platform/support-settings";
import { withPlatformTx } from "@/lib/db";
import { getPlatformSupportConfig } from "@/lib/platform/support-config";
import type { HsnCodeRow } from "@/types/database";

export const dynamic = "force-dynamic";

/** Things set once for the whole platform: your contact details and the GST code list. */
export default async function PlatformSettingsPage() {
  const [{ history, codes }, supportConfig] = await Promise.all([
    withPlatformTx(async (client) => {
      const [historyRes, codesRes] = await Promise.all([
        client.query<AccessHistoryRow>(
          `SELECT a.id, a.action, a.entity_type, a.metadata, a.created_at::text AS created_at,
                  CASE WHEN a.entity_type = 'profile'
                       THEN (SELECT p.full_name FROM public.profiles p WHERE p.id::text = a.entity_id)
                       ELSE (SELECT t.name FROM public.tenants t WHERE t.id = a.tenant_id)
                  END AS subject_name
           FROM public.audit_logs a
           WHERE a.action IN ('platform.access_blocked', 'platform.access_unblocked', 'platform.password_reset')
           ORDER BY a.created_at DESC LIMIT 40`
        ),
        client.query<HsnCodeRow>("SELECT * FROM public.hsn_codes WHERE tenant_id IS NULL ORDER BY code"),
      ]);
      return { history: historyRes.rows, codes: codesRes.rows };
    }),
    getPlatformSupportConfig(),
  ]);

  return (
    <div className="space-y-3.5">
      <h1>Settings</h1>
      <SupportSettings supportConfig={supportConfig} history={history} />
      <div className="space-y-2">
        <h2 className="text-[15px] font-semibold text-[#171717]">GST codes (HSN)</h2>
        <HsnManager hsnCodes={codes} />
      </div>
    </div>
  );
}
