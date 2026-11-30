/**
 * On Cloudflare a request stopped for using too much processor time (error 1102) can
 * leave React's per-request cache stuck on that dead request, so every later request
 * on the same server shares it. A sign-in lookup must still never cross requests.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
  cookies: null as unknown,
  /** Sign-ins whose database lookup never comes back, as when its request is killed. */
  stuck: new Set<string>(),
}));

// React's cache() as it behaves when stuck: one store, shared by every request.
vi.mock("react", () => ({
  cache: <A extends unknown[], R>(fn: (...args: A) => R) => {
    const calls: Array<{ args: A; value: R }> = [];
    return (...args: A): R => {
      const hit = calls.find((c) => c.args.every((a, i) => Object.is(a, args[i])));
      if (hit) return hit.value;
      const value = fn(...args);
      calls.push({ args, value });
      return value;
    };
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => world.cookies,
  headers: async () => new Headers(),
}));
vi.mock("@/lib/db", () => ({
  withPlatformTx: async (work: (client: unknown) => unknown) =>
    work({
      query: async (_sql: string, [userId]: [string]) => {
        if (world.stuck.has(userId)) await new Promise(() => {});
        return {
          rows: [
            {
              user_row: { id: userId, tenant_id: null, role: "owner", is_active: true, session_version: 1 },
              tenant_row: null,
              branches_json: [],
              assigned_branch_ids_json: [],
              permissions_json: [],
            },
          ],
        };
      },
    }),
}));

/** The cookie jar of one request from one signed-in person. */
async function requestFrom(userId: string) {
  const { signSessionToken, SESSION_COOKIE_NAME } = await import("@/lib/auth/crypto");
  const token = await signSessionToken({ sub: userId, tid: null, role: "owner", pa: false, sv: 1 });
  return { get: (name: string) => (name === SESSION_COOKIE_NAME ? { name, value: token } : undefined) };
}

async function whoAmI() {
  const { getServerSessionContext } = await import("@/lib/auth/session");
  return (await getServerSessionContext("tenant"))?.user.id;
}

describe("sign-in lookup when the request cache is stuck", () => {
  beforeAll(() => {
    vi.stubEnv("DATABASE_URL", "postgres://test@127.0.0.1:1/test");
  });

  it("never hands one person's sign-in to the next request", async () => {
    world.cookies = await requestFrom("asha");
    expect(await whoAmI()).toBe("asha");
    world.cookies = await requestFrom("bala");
    expect(await whoAmI()).toBe("bala");
  });

  it("does not leave later requests waiting on a lookup that died", async () => {
    world.stuck.add("chitra");
    world.cookies = await requestFrom("chitra");
    void whoAmI();
    await new Promise((resolve) => setTimeout(resolve, 20));
    world.stuck.clear();
    // The same person tries again in a new request.
    world.cookies = await requestFrom("chitra");
    await expect(
      Promise.race([whoAmI(), new Promise((resolve) => setTimeout(() => resolve("still waiting"), 500))])
    ).resolves.toBe("chitra");
  });
});
