"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { ArrowRight, Download, Search, ShieldCheck } from "lucide-react";
import { Paged } from "@/components/ui/pagination";
import { formatCompactInr, percentChange, type TrendSeries } from "@/lib/analytics/trend";
import type { TierKey } from "@/lib/constants/saas";
import {
  NeedleChart,
  PixelTrendChart,
  StatTray,
  StatusPill,
  TrayCard,
} from "@/components/ui/spark";

export interface SparkTenantRow {
  id: string;
  name: string;
  slug: string;
  vertical_key: string;
  tier: TierKey;
  status: string;
  max_users: number;
  active_users: number;
  storage_mb: string;
  created_at: string;
}

export interface SparkAuditRow {
  id: string;
  action: string;
  entity_type: string | null;
  created_at: string;
}

export interface SparkFeatureRow {
  label: string;
  category: string;
  tierCount: number;
  overrideCount: number;
}

const CATEGORY_SHORT: Array<[string, string]> = [
  ["Core", "CORE"],
  ["Billing", "BILL"],
  ["Analytics", "STAT"],
  ["Reports", "GST"],
  ["CRM", "CRM"],
  ["Inventory", "STCK"],
  ["Multi-Branch", "BRCH"],
  ["Operations", "OPS"],
  ["Storefront", "WEB"],
];

function downloadCsv(tenants: SparkTenantRow[]) {
  const rows = [
    ["Slug", "Business Name", "Vertical", "Tier", "Status", "Active Users", "Max Users", "Storage MB"],
    ...tenants.map((t) => [
      t.slug,
      t.name,
      t.vertical_key,
      t.tier,
      t.status,
      String(t.active_users),
      String(t.max_users),
      t.storage_mb,
    ]),
  ];
  // Prefix formula-like cells so spreadsheet apps treat tenant text as data.
  const safe = (v: string) => (/^[=+\-@]/.test(v) ? `'${v}` : v);
  const csv = rows.map((r) => r.map((v) => `"${safe(v).replace(/"/g, '""')}"`).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "nexus-erp-customers.csv";
  a.click();
  URL.revokeObjectURL(url);
}

export function SparkPlatformDashboard({
  ownerName,
  todayLabel,
  tenants,
  activeStaff,
  totalStaff,
  pendingResetsCount,
  totalStorageMb,
  storageCapacityMb,
  featureCoverage,
  audits,
  trend,
  newTenantsByMonth,
  newUsersByMonth,
  waitingApproval,
  resetQueueSlot,
}: {
  ownerName: string;
  todayLabel: string;
  tenants: SparkTenantRow[];
  activeStaff: number;
  totalStaff: number;
  pendingResetsCount: number;
  totalStorageMb: string;
  storageCapacityMb: number;
  featureCoverage: SparkFeatureRow[];
  audits: SparkAuditRow[];
  trend: TrendSeries;
  newTenantsByMonth: number[];
  newUsersByMonth: number[];
  /** Sign-ups the Super Admin has not decided on yet. */
  waitingApproval: number;
  resetQueueSlot?: React.ReactNode;
}) {
  const [search, setSearch] = useState("");

  const activeTenants = tenants.filter((t) => t.status === "active").length;
  const totalSeats = tenants.reduce((s, t) => s + t.max_users, 0);
  const enabledModules = featureCoverage.filter((f) => f.tierCount + f.overrideCount > 0).length;
  const adoption = CATEGORY_SHORT.flatMap(([category, short]) => {
    const group = featureCoverage.filter((f) => f.category === category);
    if (group.length === 0 || tenants.length === 0) return [];
    const possible = group.length * tenants.length;
    const pct = (n: number) => (n / possible) * 100;
    return [
      {
        label: category,
        short,
        value: pct(group.reduce((s, f) => s + f.tierCount, 0)),
        extra: pct(group.reduce((s, f) => s + f.overrideCount, 0)),
      },
    ];
  });
  const overallAdoption = adoption.length
    ? adoption.reduce((s, a) => s + a.value + a.extra, 0) / adoption.length
    : 0;
  const storagePct = storageCapacityMb > 0 ? (Number(totalStorageMb) / storageCapacityMb) * 100 : 0;

  const months = trend.Yearly;
  const thisMonth = months[months.length - 1];
  const lastMonth = months[months.length - 2];
  const billed = (p?: { collected: number; outstanding: number }) => (p ? p.collected + p.outstanding : 0);

  const filteredAudits = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return audits;
    return audits.filter((a) => a.action.toLowerCase().includes(q) || (a.entity_type ?? "").toLowerCase().includes(q));
  }, [audits, search]);

  return (
    <div className="space-y-3.5">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <h1>Welcome back, {ownerName.split(" ")[0] || "Admin"}</h1>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex h-8 items-center rounded-lg bg-white px-2.5 font-mono text-[11.5px] text-[#55555b] shadow-[0_1px_2px_rgba(0,0,0,.05),0_0_0_1px_rgba(0,0,0,.08)]">
            {todayLabel}
          </span>
          <button
            type="button"
            onClick={() => downloadCsv(tenants)}
            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-[#171717] px-2.5 text-xs font-medium text-white shadow-[0_1px_2px_rgba(0,0,0,.25),inset_0_1px_0_rgba(255,255,255,.12)] transition-colors hover:bg-[#2a2a2a]"
          >
            <Download className="h-3.5 w-3.5" />
            Export customers
          </button>
        </div>
      </div>

      {waitingApproval > 0 ? (
        <Link
          href="/platform/tenants?show=approval"
          className="flex items-center gap-3 rounded-[14px] border border-amber-300 bg-amber-50 px-4 py-3 hover:bg-amber-100"
        >
          <ShieldCheck className="h-5 w-5 shrink-0 text-amber-700" />
          <span className="min-w-0 flex-1 text-[13px] font-semibold text-[#171717]">
            {waitingApproval} new {waitingApproval === 1 ? "sign-up is" : "sign-ups are"} waiting for your approval
          </span>
          <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-800">
            Review <ArrowRight className="h-3.5 w-3.5" />
          </span>
        </Link>
      ) : null}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTray
          label="Active customers"
          value={activeTenants}
          unit={`of ${tenants.length}`}
          needles={newTenantsByMonth}
          footnote="New customers by month"
        />
        <StatTray
          label="Active Staff"
          value={activeStaff}
          unit={`of ${totalStaff} users`}
          needles={newUsersByMonth}
          footnote={`${totalSeats} seats provisioned`}
        />
        <StatTray
          label="Billed This Month"
          value={formatCompactInr(billed(thisMonth))}
          needles={months.slice(-9).map(billed)}
          change={percentChange(billed(thisMonth), billed(lastMonth))}
        />
        <StatTray
          label="Cloud Storage"
          value={totalStorageMb}
          unit="MB"
          meter={storagePct}
          footnote={`${storagePct.toFixed(1)}% of ${storageCapacityMb.toLocaleString("en-IN")} MB quota`}
        />
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,2.15fr)_minmax(0,1fr)]">
        <TrayCard title="Billing Trend" hint="Real invoices across all customers, in IST">
          <PixelTrendChart series={trend} format={formatCompactInr} />
        </TrayCard>

        <TrayCard title="Module Adoption" hint="Share of customers using each module group">
          <div className="p-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-[11.5px] text-[#77777d]">Average adoption</p>
                <p className="mt-0.5 font-mono text-[20px] font-semibold tracking-[-0.03em] text-[#171717]">
                  {Math.round(overallAdoption)}%
                </p>
              </div>
              <span className="rounded-full bg-white px-2.5 py-1 font-mono text-[10.5px] text-[#55555b] shadow-[0_0_0_1px_rgba(0,0,0,.08)]">
                {enabledModules}/{featureCoverage.length} modules
              </span>
            </div>
            <div className="mt-3">
              <NeedleChart
                height={190}
                max={100}
                format={(n) => `${Math.round(n)}%`}
                emptyMessage="No customers yet"
                items={adoption}
                valueLabel="Plan"
                extraLabel="Custom"
              />
            </div>
          </div>
        </TrayCard>
      </div>

      {pendingResetsCount > 0 && resetQueueSlot}

      <TrayCard
        title="Recent Activity"
        action={
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#a3a3a8]" />
            <input
              type="search"
              aria-label="Search recent activity"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search activity..."
              className="h-[30px] w-40 rounded-lg bg-white pl-8 pr-2 text-xs text-[#171717] shadow-[0_0_0_1px_rgba(0,0,0,.07)] placeholder:text-[#a3a3a8] focus:shadow-[0_0_0_1px_#171717] focus:outline-none sm:w-52"
            />
          </div>
        }
        bodyClassName="overflow-x-auto"
      >
        <table className="w-full text-left">
          <thead className="border-b border-[#ececee]">
            <tr>
              <th className="px-4 py-2.5">Event</th>
              <th className="px-4 py-2.5">Entity</th>
              <th className="px-4 py-2.5 text-right">Timestamp</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#f1f1f2]">
            {filteredAudits.length === 0 ? (
              <tr>
                <td colSpan={3} className="py-10 text-center text-[#77777d]">No activity found.</td>
              </tr>
            ) : (
              <Paged items={filteredAudits} size={8} asRow>{(pagedRows) => pagedRows.map((a) => (
                <tr key={a.id}>
                  <td className="px-4 py-2.5 font-medium text-[#171717]">{a.action}</td>
                  <td className="px-4 py-2.5">
                    <StatusPill tone="neutral">{a.entity_type || "platform"}</StatusPill>
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-[11px] text-[#77777d]" suppressHydrationWarning>
                    {new Date(a.created_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}
                  </td>
                </tr>
              ))}</Paged>
            )}
          </tbody>
        </table>
      </TrayCard>
    </div>
  );
}
