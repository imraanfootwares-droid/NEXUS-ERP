import crypto from "crypto";
import fs from "fs";
import path from "path";
import { Pool } from "pg";

/**
 * Programmatically applies all SQL migrations in `db/migrations/` against
 * the local embedded PostgreSQL database. Safe to call on every desktop boot.
 */
export async function runDesktopMigrations(databaseUrl: string, migrationsDir?: string): Promise<{ applied: string[]; skipped: number }> {
  const dir = migrationsDir ?? path.resolve(process.cwd(), "db/migrations");
  const pool = new Pool({
    connectionString: databaseUrl,
    ssl: false,
  });

  const applied: string[] = [];
  let skipped = 0;

  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        filename TEXT PRIMARY KEY,
        checksum_sha256 TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort();

    for (const file of files) {
      const sql = fs.readFileSync(path.join(dir, file), "utf8");
      const checksum = crypto.createHash("sha256").update(sql).digest("hex");

      const existing = await client.query<{ checksum_sha256: string }>(
        "SELECT checksum_sha256 FROM public.schema_migrations WHERE filename = $1",
        [file]
      );

      if (existing.rows.length > 0) {
        skipped++;
        continue;
      }

      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          "INSERT INTO public.schema_migrations (filename, checksum_sha256) VALUES ($1, $2)",
          [file, checksum]
        );
        await client.query("COMMIT");
        applied.push(file);
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${file} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } finally {
    client.release();
    await pool.end();
  }

  return { applied, skipped };
}
