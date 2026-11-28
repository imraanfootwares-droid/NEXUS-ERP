import type { AppChannel } from "@/lib/platform/customer-state";

/** The messages the Super Admin sends to customers. */
export function signInMessage(input: {
  name: string;
  login: string | null;
  password: string;
  channel: AppChannel;
  webAddress: string;
}): string {
  const how =
    input.channel === "desktop"
      ? "Open the Nexus ERP app on your shop PC and press Sign In (keep internet on the first time)."
      : `Sign in here: ${input.webAddress}/login`;
  return [
    `Hello ${input.name},`,
    "",
    "Your Nexus ERP sign-in:",
    `Login: ${input.login ?? ""}`,
    `Password: ${input.password}`,
    "",
    how,
  ].join("\n");
}

export function activationKeyMessage(shop: string, key: string): string {
  return [
    `Nexus ERP activation key for ${shop}:`,
    "",
    key,
    "",
    "On your PC: open Nexus ERP, paste this key on the activation screen and press “Use activation key”. No internet needed.",
  ].join("\n");
}

export function resetCodeMessage(login: string | null, code: string): string {
  return [
    "Nexus ERP password reset code (valid 24 hours):",
    "",
    code,
    "",
    `On your PC: press “Forgot password?” on the sign-in screen, enter ${login ?? "your login"}, paste this code and choose a new password.`,
  ].join("\n");
}
