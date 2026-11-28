"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { KeyRound, Loader2, Wand2 } from "lucide-react";
import { toast } from "sonner";
import { setCustomerPasswordAction } from "@/actions/customer-control";
import { generateDesktopPasswordOverrideAction } from "@/actions/platform";
import { WhatsAppSend } from "@/components/platform/whatsapp-send";
import { Alert, Button, Dialog, Form, Input, Label } from "@/components/ui/primitives";
import { resetCodeMessage, signInMessage } from "@/lib/platform/share-messages";

export interface PasswordTarget {
  id: string;
  tenantId: string;
  full_name: string;
  login: string | null;
  /** Set for Windows app customers. */
  desktop?: boolean;
  machineCode?: string | null;
  phone?: string | null;
}

function randomPassword(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  const bytes = crypto.getRandomValues(new Uint32Array(10));
  return Array.from(bytes, (b) => chars[b % chars.length]).join("");
}

/** The one place the Super Admin assigns a password. Mount it only while open. */
export function PasswordDialog({ target, onClose }: { target: PasswordTarget; onClose: () => void }) {
  const router = useRouter();
  const [value, setValue] = useState(randomPassword);
  const [mustChange, setMustChange] = useState(true);
  const [done, setDone] = useState(false);
  const [resetCode, setResetCode] = useState<string | null>(null);
  const [busy, setBusy] = useState<"set" | "reset" | null>(null);

  return (
    <Dialog
      open
      onClose={() => busy === null && onClose()}
      title="Set password"
      subtitle={`${target.full_name} · ${target.login ?? "no login name"}`}
    >
      <div className="space-y-3">
        <Form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy("set");
            try {
              const res = await setCustomerPasswordAction(target.tenantId, target.id, value, mustChange);
              if (!res.ok) {
                toast.error(res.error);
                return;
              }
              toast.success("Password set.");
              setDone(true);
              router.refresh();
            } catch {
              toast.error("Could not reach the server. Please try again.");
            } finally {
              setBusy(null);
            }
          }}
        >
          <div>
            <Label>New password (at least 8 characters)</Label>
            <div className="flex gap-2">
              <Input
                value={value}
                minLength={8}
                required
                autoComplete="off"
                onChange={(e) => {
                  setValue(e.target.value);
                  setDone(false);
                }}
                className="font-mono"
              />
              <Button
                type="button"
                variant="outline"
                aria-label="Make a new password"
                onClick={() => {
                  setValue(randomPassword());
                  setDone(false);
                }}
              >
                <Wand2 className="h-4 w-4" />
              </Button>
            </div>
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-xs text-[#27272a]">
            <input type="checkbox" checked={mustChange} onChange={(e) => setMustChange(e.target.checked)} />
            Ask them to choose their own password at next sign-in
          </label>
          <Button type="submit" className="w-full" disabled={busy !== null || value.length < 8}>
            {busy === "set" ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />} Set password
          </Button>
        </Form>
        {done ? (
          <div className="space-y-3">
            <Alert variant="success" title="Password saved. Now send it to them.">
              <span className="mt-1 block font-mono text-xs">
                {target.login} · {value}
              </span>
              {target.desktop ? (
                <span className="mt-1 block text-xs">The Windows app receives it the next time it is online.</span>
              ) : null}
            </Alert>
            <WhatsAppSend
              phone={target.phone}
              what="Sign-in details"
              message={signInMessage({
                name: target.full_name,
                login: target.login,
                password: value,
                channel: target.desktop ? "desktop" : "web",
                webAddress: window.location.origin,
              })}
            />
          </div>
        ) : null}
        {target.desktop && target.machineCode ? (
          <div className="space-y-2 border-t border-[#f1f1f2] pt-3">
            <p className="text-[11.5px] text-[#77777d]">
              Shop has no internet? Create a one-time reset code (valid 24 hours) that they enter on the sign-in screen.
            </p>
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={async () => {
                setBusy("reset");
                try {
                  const res = await generateDesktopPasswordOverrideAction({
                    tenantId: target.tenantId,
                    machineCode: target.machineCode!,
                    targetIdentifier: target.login,
                    validHours: 24,
                  });
                  setResetCode(res.token);
                } catch {
                  toast.error("Could not create a code. Check that NEXUS_LICENSE_PRIVATE_KEY is set on the server.");
                } finally {
                  setBusy(null);
                }
              }}
            >
              {busy === "reset" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5" />}
              Create offline reset code
            </Button>
            {resetCode ? (
              <div className="space-y-2">
                <pre className="max-h-24 overflow-auto whitespace-pre-wrap break-all rounded bg-[#f4f4f5] p-2 font-mono text-[10.5px]">
                  {resetCode}
                </pre>
                <WhatsAppSend phone={target.phone} what="Reset code" message={resetCodeMessage(target.login, resetCode)} />
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
