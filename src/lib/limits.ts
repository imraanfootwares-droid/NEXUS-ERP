import { isDesktopMode } from "@/lib/env";

/**
 * Row limit for a list. The Windows app shows everything it has saved (or the given
 * very high number); the web app shows fewer rows to stay within cloud limits.
 * Use as `LIMIT ${historyLimit(50)}`.
 */
export const historyLimit = (webRows: number, windowsRows: number | "ALL" = "ALL"): string =>
  String(isDesktopMode() ? windowsRows : webRows);
