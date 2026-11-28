/**
 * Can the app reach its server right now?
 *
 * The Windows app runs its server and database on the same PC, so it always can,
 * even when Windows reports no internet. Only the web app depends on the network.
 * Using `navigator.onLine` alone made the Windows app queue bills in the browser
 * instead of saving and printing them whenever the shop had no connection.
 */
export function isLocalDesktopApp(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean((window as unknown as { nexusDesktop?: { isDesktop?: boolean } }).nexusDesktop?.isDesktop);
}

export function canReachServer(): boolean {
  if (typeof navigator === "undefined") return true;
  return isLocalDesktopApp() || navigator.onLine;
}
