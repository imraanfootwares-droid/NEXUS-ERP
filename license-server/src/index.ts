import crypto from "crypto";

interface Env {
  DB: D1Database;
  BACKUP_BUCKET: R2Bucket;
  LICENSE_PRIVATE_KEY_PEM: string;
  SUPER_ADMIN_API_KEY: string;
  SUPER_ADMIN_WEBHOOK_URL?: string;
}

interface LicenseRow {
  id: string;
  shop_name: string;
  owner_name: string | null;
  owner_phone: string | null;
  machine_id: string;
  machine_code: string | null;
  status: "active" | "blocked";
  tier: "tier_1" | "tier_2" | "tier_3" | "tier_4";
  feature_overrides: string | null;
  max_users: number | null;
  max_branches: number | null;
  max_storage_mb: number | null;
  due_date: string;
  amount_due: number;
  currency: string;
  reminder_days: number;
  auto_grace_days: number;
  custom_grace_until: string | null;
  message: string | null;
  contact: string | null;
  last_seen_at: string | null;
  auto_locked_at: string | null;
  lock_notified: number;
  restore_approved_until: string | null;
  last_backup_key: string | null;
  last_backup_at: string | null;
  last_backup_bytes: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Machine-Id, X-License-Id",
      "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
    },
  });
}

function signLicenseRow(row: LicenseRow, privateKeyPem: string, opts?: { offlineCode?: boolean }): string {
  const now = new Date();
  let parsedOverrides: Record<string, boolean> | null = null;
  if (row.feature_overrides) {
    try {
      const obj = JSON.parse(row.feature_overrides);
      if (obj && typeof obj === "object" && Object.keys(obj).length > 0) parsedOverrides = obj;
    } catch {
      parsedOverrides = null;
    }
  }
  const payload = {
    v: 1,
    licenseId: row.id,
    shopName: row.shop_name,
    machineId: row.machine_id,
    status: row.status,
    tier: row.tier || "tier_1",
    featureOverrides: parsedOverrides,
    maxUsers: row.max_users ?? undefined,
    maxBranches: row.max_branches ?? undefined,
    maxStorageMb: row.max_storage_mb ?? undefined,
    dueDate: row.due_date,
    amountDue: Number(row.amount_due ?? 0),
    currency: row.currency || "INR",
    reminderDays: Number(row.reminder_days ?? 3),
    autoGraceDays: Number(row.auto_grace_days ?? 2),
    customGraceUntil: row.custom_grace_until,
    message: row.message,
    contact: row.contact,
    issuedAt: now.toISOString(),
    // Offline codes have no short online-lease requirement; online sync refreshes a 7-day lease
    leaseExpiresAt: opts?.offlineCode ? null : new Date(now.getTime() + 7 * DAY_MS).toISOString(),
    nonce: crypto.randomBytes(8).toString("hex"),
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const pem = privateKeyPem.replace(/\\n/g, "\n");
  const sig = crypto.sign(null, Buffer.from(`NX1.${encoded}`, "utf8"), pem).toString("base64url");
  return `NX1.${encoded}.${sig}`;
}

function computeDerivedState(row: LicenseRow, nowMs: number): string {
  if (row.status === "blocked") return "blocked";
  const dueMs = Date.parse(row.due_date);
  if (!Number.isFinite(dueMs)) return "active";
  const reminderStart = dueMs - (row.reminder_days ?? 3) * DAY_MS;
  const autoGraceEnd = dueMs + (row.auto_grace_days ?? 2) * DAY_MS;
  const customGraceEnd = row.custom_grace_until ? Date.parse(row.custom_grace_until) : NaN;
  const effectiveGraceEnd =
    Number.isFinite(customGraceEnd) && customGraceEnd > autoGraceEnd ? customGraceEnd : autoGraceEnd;

  if (nowMs > effectiveGraceEnd) return "auto_locked";
  if (nowMs > dueMs) return "in_grace";
  if (nowMs >= reminderStart) return "due_soon";
  return "active";
}

function requireAdmin(request: Request, env: Env): boolean {
  const auth = request.headers.get("Authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  return Boolean(env.SUPER_ADMIN_API_KEY && token === env.SUPER_ADMIN_API_KEY);
}

async function notifySuperAdmin(env: Env, text: string): Promise<void> {
  if (!env.SUPER_ADMIN_WEBHOOK_URL) return;
  try {
    await fetch(env.SUPER_ADMIN_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, content: text }),
    });
  } catch {
    // non-fatal webhook error
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") return json({ ok: true });
    const url = new URL(request.url);
    const p = url.pathname;

    // 1. Desktop client license sync & auto-lock notification
    if (request.method === "POST" && p === "/v1/license/sync") {
      const body = (await request.json()) as {
        machineId?: string;
        machineCode?: string;
        licenseId?: string | null;
        locked?: boolean;
        currentReason?: string;
      };
      if (!body.machineId) return json({ error: "machineId is required" }, 400);

      let row: LicenseRow | null = null;
      if (body.licenseId) {
        row = await env.DB.prepare("SELECT * FROM licenses WHERE id = ?").bind(body.licenseId).first<LicenseRow>();
      }
      if (!row) {
        row = await env.DB.prepare("SELECT * FROM licenses WHERE machine_id = ? OR machine_code = ?")
          .bind(body.machineId, body.machineCode ?? "")
          .first<LicenseRow>();
      }
      if (!row) {
        return json({ error: "No license found for this computer. Send your Machine Code to Super Admin." }, 404);
      }

      // Bind machine on first activation if wildcard
      if (row.machine_id === "*") {
        await env.DB.prepare("UPDATE licenses SET machine_id = ?, machine_code = ?, updated_at = datetime('now') WHERE id = ?")
          .bind(body.machineId, body.machineCode ?? null, row.id)
          .run();
        row.machine_id = body.machineId;
      } else if (row.machine_id !== body.machineId && row.machine_id !== body.machineCode) {
        return json({ error: "License is bound to another PC." }, 403);
      }

      const nowIso = new Date().toISOString();
      const derived = computeDerivedState(row, Date.now());
      const newlyLocked = derived === "auto_locked" && !row.lock_notified;

      await env.DB.prepare(
        "UPDATE licenses SET last_seen_at = ?, auto_locked_at = CASE WHEN ? = 'auto_locked' THEN COALESCE(auto_locked_at, ?) ELSE NULL END, lock_notified = CASE WHEN ? = 'auto_locked' THEN 1 ELSE 0 END WHERE id = ?"
      )
        .bind(nowIso, derived, nowIso, derived, row.id)
        .run();

      if (newlyLocked) {
        await env.DB.prepare("INSERT INTO license_events (license_id, event_type, detail) VALUES (?, 'auto_locked', ?)")
          .bind(row.id, `Overdue amount ₹${row.amount_due} past 2-day grace`)
          .run();
        await notifySuperAdmin(
          env,
          `[Nexus ERP] Shop "${row.shop_name}" (${row.id}) auto-locked after 2-day grace. Amount due: ₹${row.amount_due}.`
        );
      }

      const token = signLicenseRow(row, env.LICENSE_PRIVATE_KEY_PEM);
      return json({ token, serverTimeMs: Date.now(), state: derived });
    }

    // 2. Encrypted Backup Upload (Desktop -> Your Base R2 Vault)
    if (request.method === "PUT" && p === "/v1/backup/upload") {
      const licenseId = request.headers.get("X-License-Id") || "";
      const machineId = request.headers.get("X-Machine-Id") || "";
      const row = await env.DB.prepare("SELECT * FROM licenses WHERE id = ?").bind(licenseId).first<LicenseRow>();
      if (!row || (row.machine_id !== machineId && row.machine_id !== "*")) {
        return json({ error: "Unauthorized backup upload." }, 403);
      }
      const data = await request.arrayBuffer();
      const ts = new Date().toISOString().replace(/[:.]/g, "-");
      const key = `backups/${row.id}/${ts}.nexusbackup`;
      await env.BACKUP_BUCKET.put(key, data, {
        httpMetadata: { contentType: "application/octet-stream" },
        customMetadata: { shopName: row.shop_name, licenseId: row.id },
      });
      await env.DB.prepare(
        "UPDATE licenses SET last_backup_key = ?, last_backup_at = ?, last_backup_bytes = ?, updated_at = datetime('now') WHERE id = ?"
      )
        .bind(key, new Date().toISOString(), data.byteLength, row.id)
        .run();
      await env.DB.prepare("INSERT INTO license_events (license_id, event_type, detail) VALUES (?, 'backup_uploaded', ?)")
        .bind(row.id, `${key} (${data.byteLength} bytes)`)
        .run();
      return json({ ok: true, key, bytes: data.byteLength });
    }

    // 3. Encrypted Backup Download (Recovery on corrupted/new PC)
    if (request.method === "GET" && p === "/v1/backup/latest") {
      const licenseId = request.headers.get("X-License-Id") || url.searchParams.get("licenseId") || "";
      const machineId = request.headers.get("X-Machine-Id") || "";
      const isAdmin = requireAdmin(request, env);

      const row = await env.DB.prepare("SELECT * FROM licenses WHERE id = ?").bind(licenseId).first<LicenseRow>();
      if (!row || !row.last_backup_key) {
        return json({ error: "No cloud backup found for this shop." }, 404);
      }

      const restoreApproved =
        row.restore_approved_until && Date.parse(row.restore_approved_until) > Date.now();
      const machineMatches = row.machine_id === machineId || row.machine_id === "*";

      if (!isAdmin && !machineMatches && !restoreApproved) {
        return json({ error: "Restore requires Super Admin approval for a new PC." }, 403);
      }

      const obj = await env.BACKUP_BUCKET.get(row.last_backup_key);
      if (!obj) return json({ error: "Backup file missing in vault." }, 404);

      return new Response(obj.body, {
        status: 200,
        headers: {
          "Content-Type": "application/octet-stream",
          "X-Backup-Key": row.last_backup_key,
          "X-Backup-At": row.last_backup_at || "",
        },
      });
    }

    // 3b. Remote Desktop Auto-Update Feed (Public signed manifest + installer download from R2)
    if (request.method === "GET" && p === "/v1/updates/latest.json") {
      const obj = await env.BACKUP_BUCKET.get("releases/latest.json");
      if (!obj) return json({ error: "No release published yet." }, 404);
      return new Response(obj.body, {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    const dlMatch = p.match(/^\/v1\/updates\/download\/([^/]+)$/);
    if (request.method === "GET" && dlMatch) {
      const safeName = decodeURIComponent(dlMatch[1]);
      if (!safeName || safeName.includes("..") || safeName.includes("/")) {
        return json({ error: "Invalid filename." }, 400);
      }
      const obj = await env.BACKUP_BUCKET.get(`releases/${safeName}`);
      if (!obj) return json({ error: "Release installer not found." }, 404);
      return new Response(obj.body, {
        status: 200,
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(obj.size),
          "Content-Disposition": `attachment; filename="${safeName}"`,
        },
      });
    }

    // 4. Super Admin Endpoints
    if (p.startsWith("/v1/admin/")) {
      if (!requireAdmin(request, env)) return json({ error: "Super Admin authorization required." }, 401);

      // Push a new desktop installer binary to R2 (`releases/<filename>`)
      const upMatch = p.match(/^\/v1\/admin\/updates\/upload\/([^/]+)$/);
      if (request.method === "PUT" && upMatch) {
        const safeName = decodeURIComponent(upMatch[1]);
        if (!safeName || safeName.includes("..") || !safeName.endsWith(".exe")) {
          return json({ error: "Invalid installer filename (.exe required)." }, 400);
        }
        const data = await request.arrayBuffer();
        await env.BACKUP_BUCKET.put(`releases/${safeName}`, data, {
          httpMetadata: { contentType: "application/octet-stream" },
        });
        return json({ ok: true, key: `releases/${safeName}`, bytes: data.byteLength });
      }

      // Publish the Ed25519-signed `latest.json` manifest to R2 & record release in D1 history
      if (request.method === "PUT" && p === "/v1/admin/updates/manifest") {
        const bodyText = await request.text();
        const mf = JSON.parse(bodyText) as {
          version: string;
          filename: string;
          url: string;
          sha512: string;
          size: number;
          releaseNotes?: string;
          mandatory?: boolean;
          publishedAt?: string;
        };
        await env.DB.prepare("UPDATE desktop_releases SET is_active = 0").run();
        await env.DB.prepare(
          `INSERT INTO desktop_releases (version, filename, url, sha512, size, release_notes, mandatory, is_active, published_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
           ON CONFLICT(version) DO UPDATE SET
             filename = excluded.filename, url = excluded.url, sha512 = excluded.sha512,
             size = excluded.size, release_notes = excluded.release_notes,
             mandatory = excluded.mandatory, is_active = 1, published_at = excluded.published_at`
        )
          .bind(
            mf.version,
            mf.filename,
            mf.url,
            mf.sha512,
            Number(mf.size || 0),
            mf.releaseNotes || "",
            mf.mandatory ? 1 : 0,
            mf.publishedAt || new Date().toISOString()
          )
          .run();
        await env.BACKUP_BUCKET.put("releases/latest.json", bodyText, {
          httpMetadata: { contentType: "application/json" },
        });
        return json({ ok: true, key: "releases/latest.json", version: mf.version });
      }

      // List all archived Windows releases for Super Admin 1-click version switch / rollback
      if (request.method === "GET" && p === "/v1/admin/updates/releases") {
        const res = await env.DB.prepare(
          "SELECT version, filename, url, sha512, size, release_notes, mandatory, is_active, published_at FROM desktop_releases ORDER BY published_at DESC"
        ).all();
        return json({ releases: res.results ?? [] });
      }

      // 1-Click Super Admin Update or Emergency Rollback with strict exact version confirmation
      if (request.method === "POST" && p === "/v1/admin/updates/switch") {
        const body = (await request.json()) as {
          targetVersion: string;
          confirmVersion: string;
          mandatory?: boolean;
          reason?: string;
        };
        const target = String(body.targetVersion || "").trim();
        const confirm = String(body.confirmVersion || "").trim();
        const expectedLabel = target.startsWith("v") ? target : `v${target}`;
        if (!target || (confirm !== target && confirm !== expectedLabel)) {
          return json(
            { error: `Strict confirmation failed: type "${expectedLabel}" exactly to confirm version switch.` },
            400
          );
        }

        const rel = await env.DB.prepare("SELECT * FROM desktop_releases WHERE version = ?")
          .bind(target.replace(/^v/i, ""))
          .first<{
            version: string;
            filename: string;
            url: string;
            sha512: string;
            size: number;
            release_notes: string;
            mandatory: number;
          }>();
        if (!rel) return json({ error: `Release ${expectedLabel} not found in archive.` }, 404);

        const active = await env.DB.prepare("SELECT version FROM desktop_releases WHERE is_active = 1").first<{ version: string }>();
        const cmp = (a: string, b: string) => {
          const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
          const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
          for (let i = 0; i < 3; i++) {
            if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
          }
          return 0;
        };
        const isRollback = Boolean(active?.version && cmp(rel.version, active.version) < 0);

        const canonicalObj = {
          version: rel.version,
          filename: rel.filename,
          url: rel.url,
          sha512: rel.sha512,
          size: Number(rel.size),
          releaseNotes: body.reason
            ? `${isRollback ? "[ROLLBACK] " : ""}${body.reason}`
            : rel.release_notes || `Switched to v${rel.version}`,
          mandatory: Boolean(body.mandatory ?? (isRollback ? true : Boolean(rel.mandatory))),
          allowRollback: isRollback,
          publishedAt: new Date().toISOString(),
        };
        const pem = env.LICENSE_PRIVATE_KEY_PEM.replace(/\\n/g, "\n");
        const sig = crypto.sign(null, Buffer.from(JSON.stringify(canonicalObj), "utf8"), pem).toString("base64url");
        const signedManifest = { ...canonicalObj, signature: sig };

        await env.DB.prepare("UPDATE desktop_releases SET is_active = 0").run();
        await env.DB.prepare("UPDATE desktop_releases SET is_active = 1 WHERE version = ?").bind(rel.version).run();
        await env.BACKUP_BUCKET.put("releases/latest.json", JSON.stringify(signedManifest, null, 2), {
          httpMetadata: { contentType: "application/json" },
        });
        await env.DB.prepare("INSERT INTO license_events (license_id, event_type, detail) VALUES ('SYSTEM', ?, ?)")
          .bind(
            isRollback ? "release_rollback" : "release_switch",
            `Switched live release ${active?.version || "none"} -> ${rel.version}`
          )
          .run();

        return json({ ok: true, isRollback, activeVersion: rel.version, manifest: signedManifest });
      }

      if (request.method === "GET" && p === "/v1/admin/licenses") {
        const res = await env.DB.prepare("SELECT * FROM licenses ORDER BY due_date ASC").all<LicenseRow>();
        const nowMs = Date.now();
        const items = (res.results ?? []).map((r) => ({
          ...r,
          derived_state: computeDerivedState(r, nowMs),
        }));
        return json({ licenses: items });
      }

      if (request.method === "POST" && p === "/v1/admin/licenses") {
        const body = (await request.json()) as {
          id?: string;
          shopName: string;
          ownerName?: string;
          ownerPhone?: string;
          machineId?: string;
          dueDate: string;
          amountDue: number;
          contact?: string;
        };
        const id = body.id || `LIC-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
        await env.DB.prepare(
          `INSERT INTO licenses (id, shop_name, owner_name, owner_phone, machine_id, due_date, amount_due, contact)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
          .bind(
            id,
            body.shopName,
            body.ownerName ?? null,
            body.ownerPhone ?? null,
            body.machineId || "*",
            body.dueDate,
            Number(body.amountDue ?? 0),
            body.contact ?? null
          )
          .run();
        const created = await env.DB.prepare("SELECT * FROM licenses WHERE id = ?").bind(id).first<LicenseRow>();
        const offlineCode = created ? signLicenseRow(created, env.LICENSE_PRIVATE_KEY_PEM, { offlineCode: true }) : null;
        return json({ license: created, offlineCode }, 201);
      }

      const actionMatch = p.match(/^\/v1\/admin\/licenses\/([^/]+)\/action$/);
      if (request.method === "POST" && actionMatch) {
        const id = decodeURIComponent(actionMatch[1]);
        const row = await env.DB.prepare("SELECT * FROM licenses WHERE id = ?").bind(id).first<LicenseRow>();
        if (!row) return json({ error: "License not found" }, 404);

        const body = (await request.json()) as {
          action: "block" | "unblock" | "mark_paid" | "grant_grace" | "change_tier" | "reset_machine" | "approve_restore" | "offline_code";
          message?: string;
          amountDue?: number;
          nextDueDate?: string;
          graceDays?: number;
          machineId?: string;
          tier?: "tier_1" | "tier_2" | "tier_3" | "tier_4";
          featureOverrides?: Record<string, boolean>;
          maxUsers?: number;
          maxBranches?: number;
        };

        if (body.action === "block") {
          await env.DB.prepare(
            "UPDATE licenses SET status = 'blocked', message = ?, amount_due = COALESCE(?, amount_due), updated_at = datetime('now') WHERE id = ?"
          )
            .bind(body.message ?? "Access paused due to pending payment.", body.amountDue ?? null, id)
            .run();
        } else if (body.action === "unblock") {
          await env.DB.prepare(
            "UPDATE licenses SET status = 'active', message = NULL, updated_at = datetime('now') WHERE id = ?"
          )
            .bind(id)
            .run();
        } else if (body.action === "mark_paid") {
          const nextDue =
            body.nextDueDate || new Date(Date.now() + 30 * DAY_MS).toISOString();
          await env.DB.prepare(
            "UPDATE licenses SET status = 'active', due_date = ?, custom_grace_until = NULL, auto_locked_at = NULL, lock_notified = 0, message = NULL, updated_at = datetime('now') WHERE id = ?"
          )
            .bind(nextDue, id)
            .run();
        } else if (body.action === "grant_grace") {
          const days = Math.max(1, Number(body.graceDays ?? 3));
          const until = new Date(Date.now() + days * DAY_MS).toISOString();
          await env.DB.prepare(
            "UPDATE licenses SET status = 'active', custom_grace_until = ?, auto_locked_at = NULL, lock_notified = 0, updated_at = datetime('now') WHERE id = ?"
          )
            .bind(until, id)
            .run();
        } else if (body.action === "change_tier") {
          const nextTier = body.tier || row.tier || "tier_1";
          const nextOverrides = body.featureOverrides
            ? JSON.stringify(body.featureOverrides)
            : row.feature_overrides || "{}";
          await env.DB.prepare(
            "UPDATE licenses SET tier = ?, feature_overrides = ?, max_users = COALESCE(?, max_users), max_branches = COALESCE(?, max_branches), updated_at = datetime('now') WHERE id = ?"
          )
            .bind(nextTier, nextOverrides, body.maxUsers ?? null, body.maxBranches ?? null, id)
            .run();
        } else if (body.action === "reset_machine") {
          await env.DB.prepare(
            "UPDATE licenses SET machine_id = ?, machine_code = NULL, updated_at = datetime('now') WHERE id = ?"
          )
            .bind(body.machineId || "*", id)
            .run();
        } else if (body.action === "approve_restore") {
          const until = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
          await env.DB.prepare(
            "UPDATE licenses SET restore_approved_until = ?, updated_at = datetime('now') WHERE id = ?"
          )
            .bind(until, id)
            .run();
        }

        await env.DB.prepare("INSERT INTO license_events (license_id, event_type, detail) VALUES (?, ?, ?)")
          .bind(id, body.action, JSON.stringify(body))
          .run();

        const updated = await env.DB.prepare("SELECT * FROM licenses WHERE id = ?").bind(id).first<LicenseRow>();
        const offlineCode = updated
          ? signLicenseRow(updated, env.LICENSE_PRIVATE_KEY_PEM, { offlineCode: true })
          : null;
        return json({ ok: true, license: updated, offlineCode });
      }
    }

    return json({ error: "Not found" }, 404);
  },

  /** Daily cron: automatically flags offline/unpaid shops past due_date + 2 days and notifies Super Admin. */
  async scheduled(_event: ScheduledEvent, env: Env): Promise<void> {
    const res = await env.DB.prepare(
      "SELECT * FROM licenses WHERE status = 'active' AND lock_notified = 0"
    ).all<LicenseRow>();
    const nowMs = Date.now();
    const newlyOverdue: LicenseRow[] = [];

    for (const row of res.results ?? []) {
      if (computeDerivedState(row, nowMs) === "auto_locked") {
        newlyOverdue.push(row);
        await env.DB.prepare(
          "UPDATE licenses SET auto_locked_at = COALESCE(auto_locked_at, ?), lock_notified = 1 WHERE id = ?"
        )
          .bind(new Date(nowMs).toISOString(), row.id)
          .run();
        await env.DB.prepare("INSERT INTO license_events (license_id, event_type, detail) VALUES (?, 'auto_locked_cron', ?)")
          .bind(row.id, `Overdue past 2-day grace (₹${row.amount_due})`)
          .run();
      }
    }

    if (newlyOverdue.length > 0) {
      const summary = newlyOverdue
        .map((r) => `• ${r.shop_name} (${r.id}) — ₹${r.amount_due} (Due ${r.due_date.slice(0, 10)})`)
        .join("\n");
      await notifySuperAdmin(env, `[Nexus ERP] ${newlyOverdue.length} shop(s) auto-locked for unpaid bills:\n${summary}`);
    }
  },
};
