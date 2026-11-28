"use client";

import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ArrowDownCircle, ArrowUpCircle, CheckCircle2, RefreshCw, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Button, Card, CardContent, CardHeader, Dialog, Input, Label } from "@/components/ui/primitives";

interface DesktopReleaseRow {
  version: string;
  filename: string;
  size: number;
  release_notes: string;
  mandatory: number;
  is_active: number;
  published_at: string;
}

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  }
  return 0;
}

export function DesktopReleasesPanel() {
  const [configured, setConfigured] = useState(true);
  const [releases, setReleases] = useState<DesktopReleaseRow[]>([]);
  const [loading, setLoading] = useState(false);

  const [target, setTarget] = useState<DesktopReleaseRow | null>(null);
  const [typedConfirm, setTypedConfirm] = useState("");
  const [reason, setReason] = useState("");
  const [mandatory, setMandatory] = useState(false);
  const [switching, setSwitching] = useState(false);

  const fetchReleases = useCallback(async () => {
    const res = await fetch("/api/platform/desktop-releases", { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as { configured?: boolean; releases?: DesktopReleaseRow[] };
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchReleases();
      if (data) {
        setConfigured(Boolean(data.configured));
        setReleases(data.releases ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, [fetchReleases]);

  useEffect(() => {
    let active = true;
    fetchReleases()
      .then((data) => {
        if (!active || !data) return;
        setConfigured(Boolean(data.configured));
        setReleases(data.releases ?? []);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [fetchReleases]);

  const activeRelease = releases.find((r) => r.is_active === 1) ?? null;
  const targetIsRollback = Boolean(
    target && activeRelease && compareSemver(target.version, activeRelease.version) < 0
  );
  const expectedVersionLabel = target ? `v${target.version.replace(/^v/i, "")}` : "";
  const isStrictMatch = Boolean(target && typedConfirm.trim() === expectedVersionLabel);

  const openSwitchModal = (rel: DesktopReleaseRow) => {
    const isRb = Boolean(activeRelease && compareSemver(rel.version, activeRelease.version) < 0);
    setTarget(rel);
    setTypedConfirm("");
    setReason(isRb ? `Emergency rollback to stable v${rel.version}` : rel.release_notes || "");
    setMandatory(isRb);
  };

  const confirmSwitch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!target || !isStrictMatch) return;
    setSwitching(true);
    try {
      const res = await fetch("/api/platform/desktop-releases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetVersion: target.version,
          confirmVersion: typedConfirm.trim(),
          mandatory,
          reason: reason.trim() || undefined,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; isRollback?: boolean; activeVersion?: string; error?: string };
      if (!res.ok || !data.ok) {
        toast.error(data.error || "Could not switch desktop release.");
        return;
      }
      toast.success(
        data.isRollback
          ? `Emergency rollback pushed! All desktop shops will roll back to v${data.activeVersion}.`
          : `Update v${data.activeVersion} is now LIVE for all desktop shops.`
      );
      setTarget(null);
      await load();
    } finally {
      setSwitching(false);
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">Desktop App Releases &amp; 1-Click Emergency Rollback</h3>
          <p className="text-xs text-slate-500">
            Remotely shift all Windows desktop shops to any published version (upgrade or instant rollback).
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={() => void load()} disabled={loading}>
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {!configured ? (
          <p className="rounded-lg border border-dashed border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
            Remote release control plane not connected yet. Set <code>NEXUS_UPDATE_URL</code> and{" "}
            <code>SUPER_ADMIN_API_KEY</code> and push a build with <code>npm run desktop:publish</code> to enable 1-click remote updates &amp; rollbacks here.
          </p>
        ) : releases.length === 0 ? (
          <p className="text-xs text-slate-500">No desktop releases published yet. Run <code>npm run desktop:publish</code>.</p>
        ) : (
          <div className="divide-y divide-slate-200 rounded-xl border border-slate-200">
            {releases.map((rel) => {
              const isLive = rel.is_active === 1;
              const isRollback = Boolean(activeRelease && compareSemver(rel.version, activeRelease.version) < 0);
              return (
                <div key={rel.version} className="flex flex-wrap items-center justify-between gap-3 p-3 text-xs">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-bold text-slate-900">v{rel.version}</span>
                      {isLive ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                          <CheckCircle2 className="h-3 w-3" /> LIVE ON ALL SHOPS
                        </span>
                      ) : isRollback ? (
                        <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                          Rollback Target
                        </span>
                      ) : (
                        <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-semibold text-sky-800">
                          Newer Build
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-slate-600">{rel.release_notes || "Standard release"}</p>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      {(rel.size / (1024 * 1024)).toFixed(1)} MB • Published{" "}
                      {new Date(rel.published_at).toLocaleString("en-IN")}
                    </p>
                  </div>
                  {!isLive && (
                    <Button
                      size="sm"
                      variant={isRollback ? "danger" : "primary"}
                      onClick={() => openSwitchModal(rel)}
                    >
                      {isRollback ? (
                        <>
                          <RotateCcw className="h-3.5 w-3.5" /> Rollback to v{rel.version}
                        </>
                      ) : (
                        <>
                          <ArrowUpCircle className="h-3.5 w-3.5" /> Push v{rel.version}
                        </>
                      )}
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </CardContent>

      {/* Strict Exact-Version Confirmation Modal */}
      <Dialog
        open={Boolean(target)}
        onClose={() => !switching && setTarget(null)}
        title={targetIsRollback ? `Confirm Emergency Rollback` : `Confirm Remote App Update`}
      >
        {target && (
          <form onSubmit={confirmSwitch} className="space-y-4">
            <div
              className={`flex items-start gap-2.5 rounded-xl border p-3 text-xs ${
                targetIsRollback
                  ? "border-rose-200 bg-rose-50 text-rose-900"
                  : "border-emerald-200 bg-emerald-50 text-emerald-900"
              }`}
            >
              {targetIsRollback ? (
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
              ) : (
                <ArrowDownCircle className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
              )}
              <div>
                <p className="font-semibold">
                  {targetIsRollback ? "Emergency Rollback" : "Remote Release Push"}:{" "}
                  <span className="font-mono">
                    {activeRelease ? `v${activeRelease.version}` : "none"} → {expectedVersionLabel}
                  </span>
                </p>
                <p className="mt-1">
                  All connected Windows desktop shops will automatically back up their local database, verify the Ed25519 + SHA-512 signature, and shift to{" "}
                  <strong className="font-mono">{expectedVersionLabel}</strong>.
                </p>
              </div>
            </div>

            <div>
              <Label>Release / Rollback Note (shown to shops)</Label>
              <Input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Reason for update or rollback"
              />
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={mandatory}
                onChange={(e) => setMandatory(e.target.checked)}
              />
              Mark as <strong>Mandatory</strong> (cannot be dismissed by shop banner)
            </label>

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">
              <p className="text-xs text-slate-700">
                Strict Confirmation: Type the exact version name{" "}
                <strong className="rounded bg-white px-2 py-0.5 font-mono text-slate-900 ring-1 ring-slate-300 select-all">
                  {expectedVersionLabel}
                </strong>{" "}
                below to unlock the button:
              </p>
              <Input
                value={typedConfirm}
                onChange={(e) => setTypedConfirm(e.target.value)}
                placeholder={`Type ${expectedVersionLabel} exactly`}
                className="font-mono"
                autoComplete="off"
              />
              {typedConfirm.length > 0 && !isStrictMatch && (
                <p className="text-[11px] font-medium text-rose-600">
                  Does not match &ldquo;{expectedVersionLabel}&rdquo; yet.
                </p>
              )}
            </div>

            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setTarget(null)} disabled={switching}>
                Cancel
              </Button>
              <Button
                type="submit"
                variant={targetIsRollback ? "danger" : "primary"}
                disabled={!isStrictMatch || switching}
              >
                {switching
                  ? "Publishing..."
                  : targetIsRollback
                  ? `Confirm Rollback to ${expectedVersionLabel}`
                  : `Confirm Push ${expectedVersionLabel}`}
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </Card>
  );
}
