"use client";

import React from "react";
import { ArrowDown, ArrowUp, Loader2 } from "lucide-react";
import { Button, Dialog } from "@/components/ui/primitives";
import { TIER_ORDER, resolveUserFeatures, tierRank } from "@/lib/auth/access";
import { FEATURE_KEYS, FEATURE_META, TIER_META, type FeatureKey, type TierKey } from "@/lib/constants/saas";

export const shortTier = (t: TierKey) => t.replace("tier_", "Tier ");
export const tierName = (t: TierKey) => TIER_META[t].name.split("—")[1]?.trim() ?? shortTier(t);

/** The T1–T4 switch used for a business plan and for each person's access. */
export function TierToggle({
  value,
  max,
  onSelect,
  label,
  disabled = false,
}: {
  value: TierKey;
  /** Tiers above this one cannot be chosen (a person never exceeds the business plan). */
  max?: TierKey;
  onSelect: (next: TierKey) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <span role="radiogroup" aria-label={label} className="inline-flex shrink-0 gap-0.5 rounded-full bg-[#f1f1f2] p-[3px]">
      {TIER_ORDER.map((t) => {
        const current = t === value;
        const abovePlan = max ? tierRank(t) > tierRank(max) : false;
        return (
          <button
            key={t}
            type="button"
            role="radio"
            aria-checked={current}
            aria-label={shortTier(t)}
            disabled={disabled || abovePlan}
            title={abovePlan ? `Above the ${shortTier(max!)} business plan` : `${shortTier(t)} — ${tierName(t)}`}
            onClick={() => !current && onSelect(t)}
            className={`h-7 min-w-9 cursor-pointer rounded-full px-2 font-mono text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-35 ${
              current ? "bg-[#171717] text-white shadow-[0_1px_2px_rgba(0,0,0,.25)] disabled:opacity-100" : "text-[#77777d] hover:text-[#171717]"
            }`}
          >
            {t.replace("tier_", "T")}
          </button>
        );
      })}
    </span>
  );
}

export interface TierChange {
  who: string;
  from: TierKey;
  to: TierKey;
  features: Partial<Record<FeatureKey, boolean>> | null | undefined;
  /** True when changing the whole business plan, false for one person. */
  isPlan: boolean;
  planTier: TierKey;
}

/** Shows what a tier change adds or removes before it is saved. */
export function TierChangeDialog({
  change,
  busy,
  onCancel,
  onConfirm,
}: {
  change: TierChange;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const enabled = (tier: TierKey) => {
    const tenant = {
      tier: change.isPlan ? tier : change.planTier,
      feature_overrides: change.features ?? null,
    };
    const resolved = resolveUserFeatures(tenant, change.isPlan ? null : tier);
    return FEATURE_KEYS.filter((k) => resolved[k]);
  };
  const before = new Set(enabled(change.from));
  const after = new Set(enabled(change.to));
  const up = tierRank(change.to) > tierRank(change.from);
  const moved = up ? [...after].filter((k) => !before.has(k)) : [...before].filter((k) => !after.has(k));

  return (
    <Dialog
      open
      onClose={() => !busy && onCancel()}
      title={`${change.isPlan ? "Change plan" : "Change access"}: ${shortTier(change.from)} → ${shortTier(change.to)}`}
      subtitle={change.who}
    >
      <div className="space-y-3">
        <p className="flex items-center gap-2 text-xs font-medium text-[#171717]">
          <span className={`flex h-6 w-6 items-center justify-center rounded-full text-white ${up ? "bg-emerald-600" : "bg-rose-600"}`}>
            {up ? <ArrowUp className="h-3.5 w-3.5" /> : <ArrowDown className="h-3.5 w-3.5" />}
          </span>
          {up ? "Adds" : "Removes"} {moved.length} module{moved.length === 1 ? "" : "s"} · {tierName(change.to)}
        </p>
        {moved.length > 0 ? (
          <ul className="max-h-40 space-y-1 overflow-y-auto rounded-lg bg-[#fafafa] p-3">
            {moved.map((k) => (
              <li key={k} className="flex items-center gap-2 text-xs text-[#55555b]">
                <span className={`h-1.5 w-1.5 rounded-full ${up ? "bg-emerald-500" : "bg-rose-500"}`} />
                {FEATURE_META[k].label}
              </li>
            ))}
          </ul>
        ) : null}
        <div className="flex gap-2">
          <Button variant="outline" className="flex-1" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
          <Button className="flex-1" variant={up ? "primary" : "danger"} disabled={busy} onClick={onConfirm}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Confirm
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
