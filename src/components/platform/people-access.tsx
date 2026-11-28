"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { KeyRound, LockKeyhole, LockKeyholeOpen, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { setUserBlockAction, setUserTierAction } from "@/actions/customer-control";
import { deleteTenantUserAction, restoreTenantUserAction } from "@/actions/platform";
import { PasswordDialog } from "@/components/platform/password-dialog";
import { TierChangeDialog, TierToggle } from "@/components/platform/tier-toggle";
import { Button, Dialog, Form, Input, Label } from "@/components/ui/primitives";
import { StatusPill } from "@/components/ui/spark";
import { effectiveUserTier } from "@/lib/auth/access";
import type { FeatureKey, TierKey } from "@/lib/constants/saas";
import { formatDay, type AppChannel } from "@/lib/platform/customer-state";

export interface Person {
  id: string;
  tenant_id?: string | null;
  full_name: string;
  username: string | null;
  email: string | null;
  phone?: string | null;
  role: string;
  is_active: boolean;
  access_blocked?: boolean | null;
  tier_override?: TierKey | null;
  last_login_at?: string | null;
  deleted_at?: string | null;
  must_change_password?: boolean | null;
  /** Too many wrong passwords; opens again by itself. */
  locked_out?: boolean | null;
  /** Filled on a customer's own page. */
  invoices_created?: number | null;
  sales_total?: number | null;
}

export interface PeopleTenant {
  id: string;
  name: string;
  tier: TierKey;
  feature_overrides?: Partial<Record<FeatureKey, boolean>> | null;
  app_channel?: AppChannel;
  desktop_machine_code?: string | null;
  kyc_phone?: string | null;
}

const ROLE: Record<string, string> = { owner: "Owner", branch_admin: "Branch admin", worker: "Staff" };
const iconButton =
  "inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg bg-white px-2.5 text-xs font-medium shadow-[0_0_0_1px_rgba(0,0,0,.1)] transition-colors hover:bg-[#f4f4f5] disabled:cursor-not-allowed disabled:opacity-50";

/**
 * One business's people with everything the Super Admin can do to them:
 * access tier, password, block and delete. The only such list in the console.
 */
export function PeopleAccessList({ tenant, people }: { tenant: PeopleTenant; people: Person[] }) {
  const router = useRouter();
  const desktop = tenant.app_channel === "desktop";
  const [busy, setBusy] = useState(false);
  const [passwordFor, setPasswordFor] = useState<Person | null>(null);
  const [tierFor, setTierFor] = useState<{ person: Person; to: TierKey } | null>(null);
  const [deleteFor, setDeleteFor] = useState<Person | null>(null);
  const [deleteText, setDeleteText] = useState("");
  const confirmText = deleteFor ? deleteFor.email || deleteFor.username || deleteFor.full_name : "";

  /** Runs one change and reloads; the real reason is shown if it fails. */
  const run = async (action: () => Promise<{ ok: boolean; error?: string } | void>, success: string) => {
    setBusy(true);
    try {
      const res = await action();
      if (res && !res.ok) {
        toast.error(res.error || "Something went wrong.");
        return false;
      }
      toast.success(success);
      router.refresh();
      return true;
    } catch {
      toast.error("Could not save. Check what you typed and try again.");
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (people.length === 0) return <p className="p-3 text-xs text-[#77777d]">No people yet.</p>;

  return (
    <>
      <ul className="divide-y divide-[#f1f1f2]">
        {people.map((p) => {
          const login = p.email ?? p.username;
          return (
            <li key={p.id} className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-[#171717]">
                  {p.full_name}
                  <StatusPill tone="neutral">{ROLE[p.role] ?? p.role}</StatusPill>
                  {p.deleted_at ? <StatusPill tone="neutral">Deleted</StatusPill> : null}
                  {p.access_blocked ? <StatusPill tone="danger">Blocked</StatusPill> : null}
                  {!p.deleted_at && !p.is_active ? <StatusPill tone="neutral">Disabled</StatusPill> : null}
                  {p.must_change_password ? <StatusPill tone="warning">Temporary password</StatusPill> : null}
                  {p.locked_out ? (
                    <StatusPill tone="danger">Too many wrong tries</StatusPill>
                  ) : null}
                </p>
                <p className="truncate font-mono text-[11px] text-[#77777d]" suppressHydrationWarning>
                  {login ?? "no login"} · last sign-in {p.last_login_at ? formatDay(p.last_login_at) : "never"}
                  {!desktop && p.invoices_created
                    ? ` · ${p.invoices_created} bills · ₹${Math.round(Number(p.sales_total ?? 0)).toLocaleString("en-IN")}`
                    : ""}
                </p>
              </div>
              {p.deleted_at ? (
                <button
                  type="button"
                  className={iconButton}
                  disabled={busy}
                  onClick={() => void run(() => restoreTenantUserAction(p.id), `${p.full_name} restored.`)}
                >
                  <RotateCcw className="h-3.5 w-3.5" /> Restore
                </button>
              ) : (
                <div className="flex flex-wrap items-center gap-1.5">
                  {desktop ? null : (
                    <TierToggle
                      label={`Access tier for ${p.full_name}`}
                      value={effectiveUserTier(tenant.tier, p.tier_override)}
                      max={tenant.tier}
                      disabled={busy}
                      onSelect={(to) => setTierFor({ person: p, to })}
                    />
                  )}
                  <button type="button" className={iconButton} onClick={() => setPasswordFor(p)}>
                    <KeyRound className="h-3.5 w-3.5" /> Password
                  </button>
                  {desktop ? null : (
                    <>
                      <button
                        type="button"
                        className={`${iconButton} ${p.access_blocked ? "text-[#27272a]" : "text-rose-700"}`}
                        disabled={busy}
                        onClick={() =>
                          void run(
                            () => setUserBlockAction(tenant.id, p.id, !p.access_blocked),
                            `${p.full_name} ${p.access_blocked ? "unblocked" : "blocked"}.`
                          )
                        }
                      >
                        {p.access_blocked ? <LockKeyholeOpen className="h-3.5 w-3.5" /> : <LockKeyhole className="h-3.5 w-3.5" />}
                        {p.access_blocked ? "Unblock" : "Block"}
                      </button>
                      <button
                        type="button"
                        className={`${iconButton} text-rose-600`}
                        aria-label={`Delete ${p.full_name}`}
                        title="Delete"
                        onClick={() => {
                          setDeleteFor(p);
                          setDeleteText("");
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {desktop ? (
        <p className="border-t border-[#f1f1f2] py-2 text-[11px] text-[#77777d]">
          Windows app: staff are managed on the shop PC. Change the plan or block the whole business here.
        </p>
      ) : null}

      {passwordFor ? (
        <PasswordDialog
          key={passwordFor.id}
          onClose={() => setPasswordFor(null)}
          target={{
            id: passwordFor.id,
            tenantId: tenant.id,
            full_name: passwordFor.full_name,
            login: passwordFor.email ?? passwordFor.username,
            phone: passwordFor.phone || (passwordFor.role === "owner" ? tenant.kyc_phone : null),
            desktop,
            machineCode: tenant.desktop_machine_code,
          }}
        />
      ) : null}

      {tierFor ? (
        <TierChangeDialog
          busy={busy}
          change={{
            who: `${tierFor.person.full_name} · ${tenant.name}`,
            from: effectiveUserTier(tenant.tier, tierFor.person.tier_override),
            to: tierFor.to,
            features: tenant.feature_overrides,
            isPlan: false,
            planTier: tenant.tier,
          }}
          onCancel={() => setTierFor(null)}
          onConfirm={async () => {
            const { person, to } = tierFor;
            const ok = await run(
              () => setUserTierAction(tenant.id, person.id, to),
              `${person.full_name} now has ${to.replace("tier_", "Tier ")} access.`
            );
            if (ok) setTierFor(null);
          }}
        />
      ) : null}

      <Dialog
        open={Boolean(deleteFor)}
        onClose={() => !busy && setDeleteFor(null)}
        title="Delete this person?"
        subtitle={deleteFor ? `${deleteFor.full_name} · ${tenant.name}` : ""}
      >
        {deleteFor ? (
          <Form
            className="space-y-3"
            onSubmit={async (e) => {
              e.preventDefault();
              const ok = await run(
                () => deleteTenantUserAction(deleteFor.id, deleteText),
                `${deleteFor.full_name} deleted. You can restore them on the customer's page.`
              );
              if (ok) setDeleteFor(null);
            }}
          >
            <p className="text-xs text-[#55555b]">They can no longer sign in. Their bills and history are kept.</p>
            <div>
              <Label>
                Type <code className="font-mono font-bold">{confirmText}</code> to confirm
              </Label>
              <Input value={deleteText} onChange={(e) => setDeleteText(e.target.value)} className="font-mono" required />
            </div>
            <Button
              type="submit"
              variant="danger"
              className="w-full"
              disabled={busy || deleteText.trim().toLowerCase() !== confirmText.trim().toLowerCase()}
            >
              <Trash2 className="h-4 w-4" /> Delete
            </Button>
          </Form>
        ) : null}
      </Dialog>
    </>
  );
}
