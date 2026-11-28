import { HardDrive, Server } from "lucide-react";
import { KpiGrid } from "@/components/ui/kpi-grid";
import { Card, CardContent, CardHeader } from "@/components/ui/primitives";
import { checkDbHealth, withPlatformTx } from "@/lib/db";
import { env } from "@/lib/env";
import { checkStorageHealth } from "@/lib/storage/s3-client";
import { DataExportCard } from "@/components/ui/data-export-card";
import { BACKUP_INTERVAL_HOURS, readBackupHealth } from "@/lib/backups/scheduler";
import { DesktopReleasesPanel } from "@/components/platform/desktop-releases-panel";
import { BackupHealthCard } from "./_backup-health-card";
import { TenantHealthRows } from "./_tenant-health-rows";

export const dynamic = "force-dynamic";

export default async function PlatformInfrastructurePage() {
  const [dbHealth, storageHealth, backupHealth, info] = await Promise.all([
    checkDbHealth(),
    checkStorageHealth(),
    readBackupHealth().catch(() => null),
    withPlatformTx(async (client) => {
      const [tenantsRes, pendingRes] = await Promise.all([
        client.query<{
          id: string;
          name: string;
          slug: string;
          custom_domain: string | null;
          storage_used_bytes: string;
          last_backup: string | null;
        }>(
          `SELECT t.id, t.name, t.slug, t.custom_domain, t.storage_used_bytes,
                  (SELECT MAX(created_at)::text FROM public.tenant_backups b WHERE b.tenant_id = t.id) AS last_backup
           FROM public.tenants t ORDER BY t.name`
        ),
        client.query<{ cnt: string }>("SELECT COUNT(*)::text AS cnt FROM public.pending_uploads"),
      ]);
      return { tenants: tenantsRes.rows, pendingUploads: Number(pendingRes.rows[0]?.cnt ?? 0) };
    }),
  ]);

  const neonMb = ((dbHealth.sizeBytes ?? 0) / (1024 * 1024)).toFixed(2);
  const r2PubMb = (storageHealth.publicTotalBytes / (1024 * 1024)).toFixed(2);
  const r2PrivMb = (storageHealth.privateTotalBytes / (1024 * 1024)).toFixed(2);

  return (
    <div className="space-y-6">
      <div>
        <h1>Infrastructure &amp; backups</h1>
        <p className="mt-0.5 text-[12.5px] text-[#77777d]">
          Database and file storage health, backups, and a download of all your data.
        </p>
      </div>

      <KpiGrid
        items={[
          {
            label: "Postgres (Neon)",
            value: dbHealth.ok ? `${neonMb} MB` : "Offline",
            subtext: dbHealth.ok ? `Latency: ${dbHealth.latencyMs}ms (0.5 GB free tier)` : dbHealth.error,
            tone: dbHealth.ok ? "success" : "danger",
            icon: <Server className="h-4 w-4" />,
          },
          {
            label: "R2 Public Bucket",
            value: `${r2PubMb} MB`,
            subtext: "Compressed images & logos",
            tone: storageHealth.ok ? "info" : "warning",
            icon: <HardDrive className="h-4 w-4" />,
          },
          {
            label: "R2 Private Bucket",
            value: `${r2PrivMb} MB`,
            subtext: "Deduped gzip backups (14-day cap)",
            tone: "default",
            icon: <HardDrive className="h-4 w-4" />,
          },
          {
            label: "Pending Uploads",
            value: info.pendingUploads,
            subtext: "Auto-swept after 24h",
            tone: info.pendingUploads > 10 ? "warning" : "default",
          },
        ]}
      />

      <BackupHealthCard health={backupHealth} intervalHours={BACKUP_INTERVAL_HOURS} />

      {/* Only shown once a release server for Windows app updates is connected. */}
      {process.env.NEXUS_UPDATE_URL || env.NEXUS_LICENSE_SERVER_URL ? <DesktopReleasesPanel /> : null}

      <DataExportCard endpoint="/api/platform/export" title="Export All Platform Data" />

      <Card>
        <CardHeader>
          <h3 className="text-sm font-semibold text-slate-900">Storage &amp; last backup by customer</h3>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 border-b border-slate-200">
              <tr>
                <th className="p-2.5">Customer</th>
                <th className="p-2.5">Custom Domain</th>
                <th className="p-2.5">R2 Media Used</th>
                <th className="p-2.5">Last Backup</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              <TenantHealthRows tenants={info.tenants} />
            </tbody>
          </table>
        </CardContent>
      </Card>

    </div>
  );
}
