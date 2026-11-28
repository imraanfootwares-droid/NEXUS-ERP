/**
 * The Cloudflare Worker: serves the whole app (pages and APIs) and runs the
 * scheduled backup that keeps customer data safe.
 */
import app from "vinext/server/fetch-handler";

interface WorkerEnv {
  CRON_SECRET?: string;
}

interface WorkerContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

type FetchHandler = (request: Request, env: WorkerEnv, ctx: WorkerContext) => Response | Promise<Response>;

const handle = (app as unknown as { fetch: FetchHandler }).fetch.bind(app) as FetchHandler;

async function runDailyBackup(env: WorkerEnv, ctx: WorkerContext): Promise<void> {
  if (!env.CRON_SECRET) {
    console.error("[cron] CRON_SECRET is not set, so the scheduled backup was skipped.");
    return;
  }
  const response = await handle(
    new Request("https://scheduled.internal/api/cron/daily-backup", {
      headers: { authorization: `Bearer ${env.CRON_SECRET}` },
    }),
    env,
    ctx
  );
  const summary = await response.text();
  if (!response.ok) throw new Error(`Scheduled backup failed (${response.status}): ${summary.slice(0, 300)}`);
  console.log(`[cron] Scheduled backup: ${summary.slice(0, 300)}`);
}

const worker = {
  fetch: handle,
  async scheduled(_event: unknown, env: WorkerEnv, ctx: WorkerContext): Promise<void> {
    ctx.waitUntil(runDailyBackup(env, ctx));
  },
};

export default worker;
