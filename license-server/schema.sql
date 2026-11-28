-- Cloudflare D1 schema for Nexus ERP Desktop License & Backup Control Plane ($0 free tier)

CREATE TABLE IF NOT EXISTS licenses (
  id TEXT PRIMARY KEY,
  shop_name TEXT NOT NULL,
  owner_name TEXT,
  owner_phone TEXT,
  machine_id TEXT NOT NULL DEFAULT '*',
  machine_code TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'blocked')),
  tier TEXT NOT NULL DEFAULT 'tier_1' CHECK (tier IN ('tier_1', 'tier_2', 'tier_3', 'tier_4')),
  feature_overrides TEXT NOT NULL DEFAULT '{}',
  max_users INTEGER,
  max_branches INTEGER,
  max_storage_mb INTEGER,
  due_date TEXT NOT NULL,
  amount_due REAL NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'INR',
  reminder_days INTEGER NOT NULL DEFAULT 3,
  auto_grace_days INTEGER NOT NULL DEFAULT 2,
  custom_grace_until TEXT,
  message TEXT,
  contact TEXT,
  last_seen_at TEXT,
  auto_locked_at TEXT,
  lock_notified INTEGER NOT NULL DEFAULT 0,
  restore_approved_until TEXT,
  last_backup_key TEXT,
  last_backup_at TEXT,
  last_backup_bytes INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS license_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  license_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS desktop_releases (
  version TEXT PRIMARY KEY,
  filename TEXT NOT NULL,
  url TEXT NOT NULL,
  sha512 TEXT NOT NULL,
  size INTEGER NOT NULL,
  release_notes TEXT NOT NULL DEFAULT '',
  mandatory INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 0,
  published_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_licenses_due_date ON licenses(due_date);
CREATE INDEX IF NOT EXISTS idx_licenses_status ON licenses(status);
CREATE INDEX IF NOT EXISTS idx_events_license ON license_events(license_id, created_at DESC);
