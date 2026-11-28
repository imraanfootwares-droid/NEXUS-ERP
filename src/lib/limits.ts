import { isDesktopMode } from "@/lib/env";

/**
 * Row limit for a history list. The Windows app shows everything it has saved; the web
 * app shows the newest rows to stay within cloud limits. Use as `LIMIT ${historyLimit(50)}`.
 */
export const historyLimit = (webRows: number, windowsRows: number | "ALL" = "ALL"): string =>
  String(isDesktopMode() ? windowsRows : webRows);
