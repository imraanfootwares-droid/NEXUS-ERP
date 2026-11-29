import { withPlatformTx } from "@/lib/db";
import { isDesktopMode } from "@/lib/env";

/**
 * The online shop belongs to web app businesses only. A Windows app business
 * keeps its data on its own PC, so the website shows no shop, catalogue or
 * enquiry form for it, even if it was a web business earlier. Inside the Windows
 * app this is false: the same catalogue route makes the PDF there, on that PC.
 */
export async function isWindowsBusinessOnWeb(tenantId: string): Promise<boolean> {
  if (isDesktopMode()) return false;
  return withPlatformTx(async (client) => {
    const res = await client.query(
      "SELECT 1 FROM public.tenants WHERE id = $1 AND app_channel = 'desktop'",
      [tenantId]
    );
    return res.rows.length > 0;
  });
}
