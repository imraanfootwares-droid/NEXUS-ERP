"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, ChevronDown, Globe, Monitor, Search } from "lucide-react";
import { toast } from "sonner";
import { setCustomerPlanAction } from "@/actions/customer-control";
import { KycDetails, type KycQueueItem } from "@/components/platform/kyc-approval-queue";
import { PeopleAccessList, type Person } from "@/components/platform/people-access";
import { TierChangeDialog, TierToggle, shortTier, tierName } from "@/components/platform/tier-toggle";
import { Paged } from "@/components/ui/pagination";
import { Input } from "@/components/ui/primitives";
import { StatusPill } from "@/components/ui/spark";
import { TIER_META, type FeatureKey, type TierKey } from "@/lib/constants/saas";
import {
  APP_CHANNEL_LABEL,
  formatDay,
  getCustomerState,
  type AppChannel,
} from "@/lib/platform/customer-state";
import { getRenewalCountdown } from "@/lib/platform/renewal-status";
import type { KycStatus } from "@/types/database";
import { BILL_WARNING_AT } from "@/lib/billing/bill-limit";

export interface DirectoryTenantRow {
  id: string;
  name: string;
  slug: string;
  vertical_key: string;
  tier: TierKey;
  status: string;
  app_channel?: AppChannel;
  access_blocked?: boolean;
  grace_until?: string | null;
  desktop_last_seen_at?: string | null;
  desktop_machine_code?: string | null;
  kyc_status?: KycStatus;
  kyc_phone?: string | null;
  kyc_gstin?: string | null;
  kyc_address?: string | null;
  kyc_rejection_reason?: string | null;
  deleted_at?: string | null;
  custom_domain: string | null;
  amc_renewal_date?: string | null;
  yearly_renewal_price?: number | null;
  payment_status?: "paid" | "unpaid" | "partial";
  total_collected?: number;
  /** Bills made this financial year, and the web app limit (null for Windows). */
  bills_used?: number | null;
  bill_limit?: number | null;
  feature_overrides: Partial<Record<FeatureKey, boolean>> | null;
}

const FILTERS = [
  { id: "all", label: "All" },
  { id: "web", label: "Web app" },
  { id: "desktop", label: "Windows app" },
  { id: "approval", label: "Needs approval" },
  { id: "due", label: "Due / overdue" },
  { id: "blocked", label: "Blocked" },
  { id: "archived", label: "Archived" },
] as const;

type FilterId = (typeof FILTERS)[number]["id"];

const inr = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
const channelOf = (t: DirectoryTenantRow): AppChannel => t.app_channel ?? "web";
const priceOf = (t: DirectoryTenantRow) => Number(t.yearly_renewal_price ?? TIER_META[t.tier].priceInr);

function matches(t: DirectoryTenantRow, filter: FilterId): boolean {
  if (filter === "archived") return Boolean(t.deleted_at);
  if (t.deleted_at) return false;
  if (filter === "all") return true;
  if (filter === "web" || filter === "desktop") return channelOf(t) === filter;
  const state = getCustomerState(t);
  if (filter === "approval") return state.key === "kyc_pending" || state.key === "kyc_rejected";
  if (filter === "blocked") return state.key === "blocked" || state.key === "locked_overdue";
  const cd = getRenewalCountdown(t.amc_renewal_date);
  return cd.status === "overdue" || cd.status === "due_today" || cd.status === "due_soon";
}

/** Every customer and their people in one list. */
export function TenantsDirectoryClient({
  tenants,
  people,
  initialFilter,
}: {
  tenants: DirectoryTenantRow[];
  people: Person[];
  initialFilter?: string;
}) {
  const router = useRouter();
  const [filter, setFilter] = useState<FilterId>(FILTERS.find((f) => f.id === initialFilter)?.id ?? "all");
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [planChange, setPlanChange] = useState<{ tenant: DirectoryTenantRow; to: TierKey } | null>(null);
  const [busy, setBusy] = useState(false);

  const peopleByTenant = useMemo(() => {
    const map = new Map<string, Person[]>();
    for (const p of people) {
      if (!p.tenant_id) continue;
      map.set(p.tenant_id, [...(map.get(p.tenant_id) ?? []), p]);
    }
    return map;
  }, [people]);

  const query = search.trim().toLowerCase();
  const visible = tenants.filter((t) => {
    if (!matches(t, filter)) return false;
    if (!query) return true;
    const haystack = [t.name, t.slug, t.custom_domain, t.desktop_machine_code, t.kyc_phone];
    for (const p of peopleByTenant.get(t.id) ?? []) haystack.push(p.full_name, p.email, p.username);
    return haystack.some((v) => v?.toLowerCase().includes(query));
  });

  const live = tenants.filter((t) => !t.deleted_at);
  const collected = tenants.reduce((sum, t) => sum + Number(t.total_collected || 0), 0);
  const expected = live
    .filter((t) => !t.access_blocked && t.status === "active")
    .reduce((sum, t) => sum + priceOf(t), 0);

  const savePlan = async () => {
    if (!planChange) return;
    setBusy(true);
    try {
      const res = await setCustomerPlanAction(planChange.tenant.id, planChange.to);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(`${planChange.tenant.name} is now on ${shortTier(planChange.to)}.`);
      setPlanChange(null);
      router.refresh();
    } catch {
      toast.error("Could not reach the server. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
        <div role="group" aria-label="Show customers" className="no-scrollbar flex max-w-full gap-0.5 overflow-x-auto rounded-full bg-[#f1f1f2] p-[3px]">
          {FILTERS.map((f) => {
            const count = tenants.filter((t) => matches(t, f.id)).length;
            const active = filter === f.id;
            return (
              <button
                key={f.id}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(f.id)}
                className={`inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
                  active ? "bg-white text-[#171717] shadow-[0_1px_2px_rgba(0,0,0,.08),0_0_0_1px_rgba(0,0,0,.03)]" : "text-[#77777d] hover:text-[#171717]"
                }`}
              >
                {f.label}
                <span className={`font-mono text-[10.5px] ${count > 0 && (f.id === "approval" || f.id === "blocked") ? "font-semibold text-rose-600" : "text-[#a3a3a8]"}`}>
                  {count}
                </span>
              </button>
            );
          })}
        </div>
        <div className="relative w-full lg:max-w-72">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 z-10 h-3.5 w-3.5 -translate-y-1/2 text-[#a3a3a8]" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search business, person or phone"
            aria-label="Search customers"
            className="!pl-8"
          />
        </div>
      </div>

      <p className="text-[11.5px] text-[#77777d]">
        Collected {inr(collected)} · {inr(expected)} per year expected
      </p>

      {visible.length === 0 ? (
        <div className="ui-tray">
          <p className="ui-surface px-4 py-10 text-center text-[13px] text-[#77777d]">
            {tenants.length === 0 ? "No customers yet. Add your first one." : "No customers match."}
          </p>
        </div>
      ) : (
        <Paged items={visible} size={12}>
          {(rows) => (
            <ul className="space-y-2">
              {rows.map((t) => {
                const state = getCustomerState(t);
                const channel = channelOf(t);
                const countdown = getRenewalCountdown(t.amc_renewal_date);
                const team = (peopleByTenant.get(t.id) ?? []).filter((p) => !p.deleted_at);
                const waiting = !t.deleted_at && (t.kyc_status === "pending" || t.kyc_status === "rejected");
                const expanded = open[t.id] ?? visible.length === 1;
                const owner = team.find((p) => p.role === "owner");
                return (
                  <li key={t.id} className="ui-tray">
                    <div className="ui-surface">
                      <div className="flex flex-col gap-3 p-3 xl:flex-row xl:items-center">
                        <button
                          type="button"
                          aria-expanded={expanded}
                          aria-label={`${expanded ? "Hide" : "Show"} people in ${t.name}`}
                          onClick={() => setOpen((prev) => ({ ...prev, [t.id]: !expanded }))}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
                        >
                          <ChevronDown className={`h-4 w-4 shrink-0 text-[#a3a3a8] transition-transform ${expanded ? "" : "-rotate-90"}`} />
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#171717] text-[11px] font-semibold text-white">
                            {t.name.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("") || "NX"}
                          </span>
                          <span className="min-w-0">
                            <span className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-[13.5px] font-semibold text-[#171717]">{t.name}</span>
                              <StatusPill tone={channel === "desktop" ? "warning" : "neutral"}>
                                <span className="inline-flex items-center gap-1 whitespace-nowrap">
                                  {channel === "desktop" ? <Monitor className="h-3 w-3" /> : <Globe className="h-3 w-3" />}
                                  {APP_CHANNEL_LABEL[channel]}
                                </span>
                              </StatusPill>
                              <span title={state.detail} suppressHydrationWarning>
                                <StatusPill tone={state.tone}>{state.label}</StatusPill>
                              </span>
                            </span>
                            <span className="block truncate text-[11px] text-[#77777d]">
                              {team.length} {team.length === 1 ? "person" : "people"}
                              {owner ? ` · ${owner.full_name}` : ""}
                            </span>
                          </span>
                        </button>

                        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pl-6 xl:pl-0">
                          <div className="min-w-28 leading-tight" suppressHydrationWarning>
                            <span className="block text-[10.5px] text-[#a3a3a8]">Renewal</span>
                            <span className={`block text-xs font-semibold ${countdown.tone === "danger" ? "text-rose-700" : countdown.tone === "warning" ? "text-amber-700" : "text-[#171717]"}`}>
                              {countdown.status === "unset" ? "No date" : countdown.label}
                            </span>
                            {t.amc_renewal_date ? (
                              <span className="block text-[10.5px] text-[#77777d]">{formatDay(t.amc_renewal_date)}</span>
                            ) : null}
                          </div>
                          <div className="min-w-24 leading-tight">
                            <span className="block text-[10.5px] text-[#a3a3a8]">Yearly</span>
                            <span className="block font-mono text-xs font-semibold text-[#171717]">{inr(priceOf(t))}</span>
                            <span
                              className={`block text-[10.5px] font-medium ${
                                t.payment_status === "paid" ? "text-emerald-700" : t.payment_status === "partial" ? "text-amber-700" : "text-rose-700"
                              }`}
                            >
                              {t.payment_status === "paid" ? "Paid" : t.payment_status === "partial" ? "Part paid" : "Unpaid"}
                            </span>
                          </div>
                          <Link
                            href={`/platform/tenants/${t.id}`}
                            title={channel === "web" ? "Open to raise or lower this limit" : "The Windows app has no bill limit"}
                            className="min-w-28 leading-tight"
                          >
                            <span className="block text-[10.5px] text-[#a3a3a8]">Bills this year</span>
                            {t.bill_limit === null || t.bill_limit === undefined ? (
                              <span className="block text-xs font-semibold text-[#171717]">No limit</span>
                            ) : (
                              <>
                                <span
                                  className={`block font-mono text-xs font-semibold ${
                                    Number(t.bills_used) >= t.bill_limit
                                      ? "text-rose-700"
                                      : Number(t.bills_used) >= t.bill_limit * BILL_WARNING_AT
                                        ? "text-amber-700"
                                        : "text-[#171717]"
                                  }`}
                                >
                                  {Number(t.bills_used ?? 0).toLocaleString("en-IN")} / {t.bill_limit.toLocaleString("en-IN")}
                                </span>
                                <span className="block text-[10.5px] text-[#77777d]">
                                  {Number(t.bills_used) >= t.bill_limit
                                    ? "Limit reached"
                                    : `${(t.bill_limit - Number(t.bills_used ?? 0)).toLocaleString("en-IN")} left`}
                                </span>
                              </>
                            )}
                          </Link>
                          <div className="leading-tight">
                            <span className="mb-0.5 block text-[10.5px] text-[#a3a3a8]">Plan · {tierName(t.tier)}</span>
                            <TierToggle
                              label={`Plan for ${t.name}`}
                              value={t.tier}
                              disabled={busy || Boolean(t.deleted_at)}
                              onSelect={(to) => setPlanChange({ tenant: t, to })}
                            />
                          </div>
                          <Link
                            href={`/platform/tenants/${t.id}`}
                            className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-lg bg-[#171717] px-3 text-xs font-semibold text-white hover:bg-[#2a2a2a]"
                          >
                            Manage <ArrowRight className="h-3.5 w-3.5" />
                          </Link>
                        </div>
                      </div>

                      {waiting ? (
                        <div className="border-t border-amber-200 bg-amber-50/50 px-4 py-3">
                          <KycDetails
                            item={
                              {
                                id: t.id,
                                name: t.name,
                                slug: t.slug,
                                vertical_key: t.vertical_key,
                                tier: t.tier,
                                kyc_status: t.kyc_status!,
                                app_channel: channel,
                                kyc_phone: t.kyc_phone ?? null,
                                kyc_gstin: t.kyc_gstin ?? null,
                                kyc_address: t.kyc_address ?? null,
                                kyc_submitted_at: null,
                                kyc_rejection_reason: t.kyc_rejection_reason ?? null,
                                owner_name: owner?.full_name ?? null,
                                owner_email: owner?.email ?? null,
                              } satisfies KycQueueItem
                            }
                          />
                        </div>
                      ) : null}

                      {expanded ? (
                        <div className="border-t border-[#f1f1f2] bg-[#fcfcfc] px-4">
                          <PeopleAccessList tenant={t} people={team} />
                        </div>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Paged>
      )}

      {planChange ? (
        <TierChangeDialog
          busy={busy}
          change={{
            who: `${planChange.tenant.name} (whole business)`,
            from: planChange.tenant.tier,
            to: planChange.to,
            features: planChange.tenant.feature_overrides,
            isPlan: true,
            planTier: planChange.tenant.tier,
          }}
          onCancel={() => setPlanChange(null)}
          onConfirm={() => void savePlan()}
        />
      ) : null}
    </div>
  );
}
