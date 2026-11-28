/**
 * Gets you back into the Super Admin. Passwords are stored scrambled and cannot be
 * read back, so this sets a new random one and prints it in your own terminal.
 *
 *   npm run superadmin:reset -- --list               show the sign-in name(s) only
 *   npm run superadmin:reset                         set a new password
 *   npm run superadmin:reset -- --email=you@x.com    when there is more than one
 */
import dotenv from "dotenv";
dotenv.config({ path: ".env.local", quiet: true });
dotenv.config({ quiet: true });
import { Pool } from "pg";
import { generateTempPassword, hashPassword } from "../src/lib/auth/crypto";

async function main() {
  const url =
    process.env.DATABASE_URL_MIGRATE || process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL_UNPOOLED or DATABASE_URL_MIGRATE is required (see .env.local).");

  const args = process.argv.slice(2);
  const listOnly = args.includes("--list");
  const wanted = args.find((a) => a.startsWith("--email="))?.slice("--email=".length).trim().toLowerCase();

  const local = url.includes("localhost") || url.includes("127.0.0.1");
  const pool = new Pool({ connectionString: url, ssl: local ? false : { rejectUnauthorized: false } });
  try {
    const admins = await pool.query<{ id: string; email: string | null; username: string | null }>(
      `SELECT id, email, username FROM public.profiles
       WHERE is_platform_admin = true AND deleted_at IS NULL
       ORDER BY created_at`
    );
    if (admins.rows.length === 0) {
      console.log("There is no Super Admin yet. Create one with:  npm run provision:owner");
      return;
    }
    const show = () =>
      admins.rows.forEach((a) => console.log(`  email: ${a.email ?? "—"}    username: ${a.username ?? "—"}`));
    if (listOnly) {
      console.log("Super Admin account(s):");
      show();
      return;
    }
    const matches = wanted ? admins.rows.filter((a) => a.email?.toLowerCase() === wanted) : admins.rows;
    if (matches.length !== 1) {
      console.log(wanted ? "No Super Admin has that email. Accounts:" : "More than one Super Admin. Add --email=... :");
      show();
      process.exitCode = 1;
      return;
    }

    const admin = matches[0];
    const password = generateTempPassword(16);
    await pool.query(
      `UPDATE public.profiles
       SET password_hash = $1, must_change_password = false, session_version = session_version + 1,
           failed_login_count = 0, locked_until = NULL, is_active = true
       WHERE id = $2 AND is_platform_admin = true`,
      [hashPassword(password), admin.id]
    );
    console.log("New Super Admin sign-in (shown only once, save it in your password manager):");
    console.log(`  Sign in with: ${admin.email ?? admin.username}`);
    console.log(`  Password:     ${password}`);
    console.log("Anyone signed in with the old password has been signed out.");
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Could not reset the Super Admin password:", err instanceof Error ? err.message : err);
  process.exit(1);
});
