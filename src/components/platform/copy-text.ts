"use client";

import { toast } from "sonner";

export function copyText(text: string, what: string) {
  navigator.clipboard
    ?.writeText(text)
    .then(() => toast.success(`${what} copied`))
    .catch(() => toast.error("Could not copy. Select the text and copy it."));
}
