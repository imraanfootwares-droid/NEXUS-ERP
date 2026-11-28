"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { KeyRound, LogOut } from "lucide-react";
import { Paged } from "@/components/ui/pagination";
import { toast } from "sonner";
import { adminSetUserPasswordAction } from "@/actions/platform";
import { Form, Badge, Button, Card, CardContent, CardHeader, Dialog, Input, Label } from "@/components/ui/primitives";

export function PlatformLogoutButton({ fullWidth = false }: { fullWidth?: boolean }) {
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={async (e) => {
        const btn = e.currentTarget;
        if (btn.disabled) return;
        btn.disabled = true;
        try {
          await fetch("/api/auth?scope=platform", { method: "DELETE" });
        } finally {
          router.push("/login?portal=super");
          router.refresh();
        }
      }}
      className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-[#55555b] hover:bg-rose-50 hover:text-rose-700 transition-colors cursor-pointer ${
        fullWidth ? "w-full" : ""
      }`}
    >
      <LogOut className="h-3.5 w-3.5" />
      <span className="hidden sm:inline">Sign Out</span>
    </button>
  );
}

export function PasswordResetQueueCard({
  requests,
}: {
  requests: Array<{
    id: string;
    user_id: string;
    identifier_submitted: string;
    note: string | null;
    created_at: string;
    tenant_name: string | null;
    full_name: string | null;
    role: string | null;
  }>;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<(typeof requests)[0] | null>(null);
  const [newPw, setNewPw] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    setBusy(true);
    try {
      await adminSetUserPasswordAction(selected.user_id, newPw, true);
      toast.success("Password updated & reset request resolved.");
      setSelected(null);
      setNewPw("");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">
            Pending Password Reset Requests ({requests.length})
          </h3>
          {requests.length > 0 && <Badge variant="warning">Action Required</Badge>}
        </CardHeader>
        <CardContent>
          {requests.length === 0 ? (
            <p className="text-xs text-slate-500">No pending password reset requests.</p>
          ) : (
            <div className="space-y-2">
              <Paged items={requests} size={5}>{(pagedRows) => pagedRows.map((r) => (
                <div
                  key={r.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50/60 p-3 text-xs"
                >
                  <div>
                    <p className="font-semibold text-slate-900">
                      {r.full_name ?? r.identifier_submitted}{" "}
                      <span className="text-slate-500">({r.role})</span>
                    </p>
                    <p className="text-slate-600">
                      {r.tenant_name ?? "Platform"} • Submitted: {r.identifier_submitted}
                      {r.note ? ` • "${r.note}"` : ""}
                    </p>
                  </div>
                  <Button size="sm" onClick={() => setSelected(r)}>
                    <KeyRound className="h-3.5 w-3.5" />
                    Set New Password
                  </Button>
                </div>
              ))}</Paged>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        title="Set New Password"
        subtitle={selected ? `User: ${selected.full_name ?? selected.identifier_submitted}` : ""}
      >
        <Form onSubmit={submit} className="space-y-3">
          <div>
            <Label>New Temporary Password (min 8 chars)</Label>
            <Input
              type="text"
              minLength={8}
              value={newPw}
              onChange={(e) => setNewPw(e.target.value)}
              placeholder="Enter new password"
              required
            />
          </div>
          <Button type="submit" className="w-full" disabled={busy}>
            Save Password &amp; Revoke Old Sessions
          </Button>
        </Form>
      </Dialog>
    </>
  );
}
