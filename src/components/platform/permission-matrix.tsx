"use client";

import React from "react";
import { useRouter } from "next/navigation";
import { Check } from "lucide-react";
import { toast } from "sonner";
import { updatePermissionMatrixAction } from "@/actions/platform";
import { FEATURE_META, PERMISSION_DEFINITIONS, type TenantRole } from "@/lib/constants/saas";

type RoleFlags = { owner: boolean; branch_admin: boolean; worker: boolean };

/** What each role can do in one business. */
export function PermissionMatrix({
  tenantId,
  globalDefaults,
  tenantOverrides,
}: {
  tenantId: string;
  globalDefaults: Record<string, RoleFlags>;
  tenantOverrides: Record<string, Record<string, RoleFlags>>;
}) {
  const router = useRouter();
  const activeMap = tenantOverrides[tenantId] ?? globalDefaults;

  const togglePerm = async (permKey: string, role: TenantRole, current: boolean) => {
    try {
      await updatePermissionMatrixAction(tenantId, role, permKey, !current);
      toast.success("Permission updated.");
      router.refresh();
    } catch {
      toast.error("Could not update the permission.");
    }
  };

  const grouped = new Map<string, Array<(typeof PERMISSION_DEFINITIONS)[number]>>();
  for (const p of PERMISSION_DEFINITIONS) {
    const list = grouped.get(p.module) ?? [];
    list.push(p);
    grouped.set(p.module, list);
  }
  const modules = Array.from(grouped.entries());

  return (
    <div className="space-y-3">
      <div className="ui-tray">
        <div className="ui-surface flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3">
          <div>
            <h3 className="text-[13px] font-semibold text-[#171717]">
              What each role can do ({PERMISSION_DEFINITIONS.length} permissions)
            </h3>
            <p className="text-[11.5px] text-[#77777d]">
              Applies to this business only. Click a box to allow or block it.
            </p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        {modules.map(([modName, perms]) => (
          <div key={modName} className="ui-tray">
            <div className="ui-surface overflow-hidden">
              <div className="grid grid-cols-[1fr_52px_52px_52px] items-center border-b border-[#ececee] bg-[#fafafa] px-3 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.05em] text-[#77777d]">
                <span className="text-[#171717]">
                  {modName} <span className="font-normal text-[#a3a3a8]">({perms.length})</span>
                </span>
                <span className="text-center">Owner</span>
                <span className="text-center">Admin</span>
                <span className="text-center">Worker</span>
              </div>
              <div className="divide-y divide-[#f1f1f2]">
                {perms.map((p) => {
                  const row = activeMap[p.key] ?? {
                    owner: p.owner,
                    branch_admin: p.branch_admin,
                    worker: p.worker,
                  };
                  const tierBadge = FEATURE_META[p.feature].minTier.replace("tier_", "T");
                  return (
                    <div
                      key={p.key}
                      className="grid grid-cols-[1fr_52px_52px_52px] items-center px-3 py-1.5 text-xs hover:bg-[#fafafa]"
                    >
                      <div className="flex min-w-0 items-center gap-1.5 pr-2">
                        <span className="truncate font-medium text-[#171717]">{p.label}</span>
                        <span className="shrink-0 rounded bg-[#f1f1f2] px-1 py-px font-mono text-[9.5px] font-medium text-[#77777d]">
                          {tierBadge}
                        </span>
                      </div>
                      {(["owner", "branch_admin", "worker"] as TenantRole[]).map((role) => (
                        <div key={role} className="flex justify-center">
                          <button
                            type="button"
                            onClick={() => togglePerm(p.key, role, row[role])}
                            role="checkbox"
                            aria-checked={row[role]}
                            aria-label={`${p.label} for ${role.replace("_", " ")}`}
                            className={`inline-flex h-[18px] w-[18px] items-center justify-center rounded-[5px] cursor-pointer transition-all active:scale-90 ${
                              row[role]
                                ? "bg-[#171717] text-white shadow-2xs"
                                : "bg-white text-transparent shadow-[inset_0_0_0_1px_rgba(0,0,0,.18)] hover:bg-[#f4f4f5]"
                            }`}
                          >
                            <Check className="h-3 w-3" strokeWidth={3} />
                          </button>
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
