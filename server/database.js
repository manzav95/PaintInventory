const { Pool } = require("pg");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const BCRYPT_ROUNDS = 12;

// Use DATABASE_URL from env (Supabase connection string). Never commit the real URL.
const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error(
    "DATABASE_URL is not set. Create server/.env with DATABASE_URL=postgresql://postgres:Dsz86yh38y5M6AXX@db.ybcupkvyecibieasbwim.supabase.co:5432/postgres",
  );
}

const pool = new Pool({
  connectionString,
  ssl: connectionString.includes("supabase")
    ? { rejectUnauthorized: false }
    : false,
});

pool.on("error", (err) => {
  console.error("PostgreSQL pool error:", err.message);
});

/** Parse gallon qty from API/DB (supports 0.25 increments). */
function parseStoredGallons(val) {
  const n = parseFloat(val);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * 4) / 4;
}

const REPORT_TZ = "America/Los_Angeles";

/** Today YYYY-MM-DD in Pacific (matches shop calendar). */
function todayReportIso(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: REPORT_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/** Calendar YYYY-MM-DD parts — plain dates as written; timestamps via Pacific. */
function calendarDateParts(d) {
  if (d == null || d === "") return null;
  const s = String(d).trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m && (s.length === 10 || s[10] === "T" || s[10] === " ")) {
    if (s.length > 10 && /[T\s]\d{2}:/.test(s)) {
      const iso = todayReportIso(new Date(s));
      const [y, mo, day] = iso.split("-").map(Number);
      return { year: y, month: mo, day };
    }
    return { year: +m[1], month: +m[2], day: +m[3] };
  }
  const dt = d instanceof Date ? d : new Date(s);
  if (Number.isNaN(dt.getTime())) return null;
  // Postgres DATE values often arrive as UTC midnight — keep that calendar day.
  if (
    dt.getUTCHours() === 0 &&
    dt.getUTCMinutes() === 0 &&
    dt.getUTCSeconds() === 0 &&
    dt.getUTCMilliseconds() === 0
  ) {
    return {
      year: dt.getUTCFullYear(),
      month: dt.getUTCMonth() + 1,
      day: dt.getUTCDate(),
    };
  }
  const iso = todayReportIso(dt);
  const [y, mo, day] = iso.split("-").map(Number);
  return { year: y, month: mo, day };
}

function addDaysIso(iso, days) {
  const key = String(iso || "").trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return "";
  const [y, mo, day] = key.split("-").map(Number);
  const utc = new Date(Date.UTC(y, mo - 1, day, 12));
  utc.setUTCDate(utc.getUTCDate() + days);
  return `${utc.getUTCFullYear()}-${String(utc.getUTCMonth() + 1).padStart(2, "0")}-${String(utc.getUTCDate()).padStart(2, "0")}`;
}

/** Morning dump is counted on the previous shop workday (Mon–Fri). */
function previousWorkdayPacific(iso = todayReportIso()) {
  const start = /^\d{4}-\d{2}-\d{2}$/.test(String(iso || "").slice(0, 10))
    ? String(iso).slice(0, 10)
    : todayReportIso();
  let d = addDaysIso(start, -1);
  if (!d) return start;
  const [y, mo, day] = d.split("-").map(Number);
  const dow = new Date(Date.UTC(y, mo - 1, day, 12)).getUTCDay();
  if (dow === 0) return addDaysIso(d, -2);
  if (dow === 6) return addDaysIso(d, -1);
  return d;
}

/** Shop usage clock ("4:57 PM", "16:57") + calendar day → local parseable timestamp. */
function materialUsageTimestamp(entryDate, entryTime) {
  const date = String(entryDate || "").trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const time = String(entryTime || "12:00").trim();
  const match = time.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  let hour = 12;
  let minute = 0;
  let second = 0;
  if (match) {
    hour = parseInt(match[1], 10);
    minute = parseInt(match[2], 10);
    second = match[3] ? parseInt(match[3], 10) : 0;
    const ampm = (match[4] || "").toUpperCase();
    if (ampm === "PM" && hour !== 12) hour += 12;
    if (ampm === "AM" && hour === 12) hour = 0;
  }
  return `${date}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:${String(second).padStart(2, "0")}`;
}

/** Today's waste log is labeled as the previous workday. Other dates stay as entered. */
function labeledWasteEntryDate(iso) {
  const today = todayReportIso();
  const key = String(iso || "").trim().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(key) && key !== today) return key;
  return previousWorkdayPacific(today);
}

function weekMondayKey(d) {
  const parts = calendarDateParts(d);
  if (!parts) return "unknown";
  const utc = new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 12));
  const dow = utc.getUTCDay();
  utc.setUTCDate(utc.getUTCDate() - ((dow + 6) % 7));
  return `${utc.getUTCFullYear()}-${String(utc.getUTCMonth() + 1).padStart(2, "0")}-${String(utc.getUTCDate()).padStart(2, "0")}`;
}

function bucketKeyFromCalendarDate(d, trunc) {
  const parts = calendarDateParts(d);
  if (!parts) return null;
  if (trunc === "lifetime") return "lifetime";
  if (trunc === "year") return String(parts.year);
  if (trunc === "month") {
    return `${parts.year}-${String(parts.month).padStart(2, "0")}`;
  }
  if (trunc === "day") {
    return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
  }
  if (trunc === "week") {
    return weekMondayKey(d);
  }
  return null;
}

function auditQtyGallons(details) {
  const q = parseFloat(details?.quantityChange);
  if (Number.isFinite(q)) return Math.abs(q);
  const q2 = parseFloat(details?._quantityChange);
  if (Number.isFinite(q2)) return Math.abs(q2);
  const oldQ = parseFloat(details?.oldQuantity);
  const newQ = parseFloat(details?.newQuantity);
  if (Number.isFinite(oldQ) && Number.isFinite(newQ)) {
    return Math.abs(oldQ - newQ);
  }
  return 0;
}

/** SQL expression: period start (date) in Pacific for a timestamptz/text column. */
function sqlPacificBucket(expr, trunc) {
  const localTs = `(timezone('${REPORT_TZ}', (${expr})::timestamptz))`;
  if (trunc === "lifetime") return `'2026-01-01'::date`;
  if (trunc === "year") return `date_trunc('year', ${localTs})::date`;
  if (trunc === "day") return `(${localTs})::date`;
  if (trunc === "month") return `date_trunc('month', ${localTs})::date`;
  // week = Monday of ISO week in Pacific
  return `date_trunc('week', ${localTs})::date`;
}

function sqlDateBucket(expr, trunc) {
  // Calendar DATE columns (no timezone) — truncate in place.
  if (trunc === "lifetime") return `'2026-01-01'::date`;
  if (trunc === "year") return `date_trunc('year', (${expr})::timestamp)::date`;
  if (trunc === "day") return `(${expr})::date`;
  if (trunc === "month") return `date_trunc('month', (${expr})::timestamp)::date`;
  return `date_trunc('week', (${expr})::timestamp)::date`;
}

/** Normalize API row for AP vs mixing: single boolean is_mixing (default true). */
function normalizeItemPoFields(row) {
  if (!row) return row;
  // Strip legacy PO fields from all API responses.
  // (Columns may still exist in DB, but we don't want them in JSON.)
  // eslint-disable-next-line no-unused-vars
  const { po_label_ap, po_label_mixing, po_lane, ...rest } = row;
  if (rest.is_mixing === true || rest.is_mixing === false) return rest;
  // If legacy booleans exist, derive is_mixing from them (AP => is_mixing=false).
  if (po_label_ap === true && po_label_mixing !== true) {
    return { ...rest, is_mixing: false };
  }
  if (po_label_mixing === true && po_label_ap !== true) {
    return { ...rest, is_mixing: true };
  }
  return { ...rest, is_mixing: true };
}

class Database {
  constructor() {
    this.pool = pool;
  }

  async connect() {
    try {
      const client = await this.pool.connect();
      await this.initTables(client);
      client.release();
      // Schema only on boot. One-shot data repairs live behind admin API
      // endpoints (sync-job-history, sync-recycle-dates) — do not re-run them
      // on every restart.
      console.log("Connected to PostgreSQL database");
    } catch (err) {
      console.error("Error connecting to database:", err);
      throw err;
    }
  }

  /**
   * One-shot: fill is_mixing from legacy PO flags, then clear those columns.
   * Not run on boot — call manually if an old DB still has NULL is_mixing.
   */
  async backfillMixingDefaults() {
    const now = new Date().toISOString();
    try {
      await this.pool.query(
        `UPDATE items
         SET is_mixing = false, "updatedAt" = $1
         WHERE is_mixing IS NULL AND po_label_ap = true`,
        [now],
      );
      await this.pool.query(
        `UPDATE items
         SET is_mixing = true, "updatedAt" = $1
         WHERE is_mixing IS NULL`,
        [now],
      );
      await this.pool.query(
        `UPDATE items
         SET po_label_ap = NULL,
             po_label_mixing = NULL,
             po_lane = NULL,
             "updatedAt" = $1
         WHERE po_label_ap IS NOT NULL OR po_label_mixing IS NOT NULL OR po_lane IS NOT NULL`,
        [now],
      );
      console.log("[DB] is_mixing backfilled and legacy PO fields cleared");
    } catch (e) {
      console.error("[DB] is_mixing backfill failed:", e?.message || e);
    }
  }

  async initTables(client) {
    await client.query(`
      CREATE TABLE IF NOT EXISTS items (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        quantity INTEGER DEFAULT 0,
        description TEXT DEFAULT '',
        location TEXT DEFAULT '',
        "lastScanned" TEXT,
        "lastScannedBy" TEXT,
        "createdAt" TEXT NOT NULL,
        "updatedAt" TEXT NOT NULL,
        "minQuantity" INTEGER DEFAULT NULL
      )
    `);
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'items' AND column_name = 'minQuantity') THEN
          ALTER TABLE items ADD COLUMN "minQuantity" INTEGER DEFAULT NULL;
        END IF;
      END $$
    `);
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'items' AND column_name = 'price') THEN
          ALTER TABLE items ADD COLUMN price REAL DEFAULT NULL;
        END IF;
      END $$
    `);
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'items' AND column_name = 'type') THEN
          ALTER TABLE items ADD COLUMN "type" TEXT DEFAULT NULL;
        END IF;
      END $$
    `);
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'items' AND column_name = 'display_order') THEN
          ALTER TABLE items ADD COLUMN "display_order" INTEGER DEFAULT 0;
        END IF;
      END $$
    `);
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'items' AND column_name = 'hex_color') THEN
          ALTER TABLE items ADD COLUMN hex_color TEXT DEFAULT NULL;
        END IF;
      END $$
    `);
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'items' AND column_name = 'recycle_date') THEN
          ALTER TABLE items ADD COLUMN recycle_date TEXT DEFAULT NULL;
        END IF;
      END $$
    `);
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'items' AND column_name = 'lot_date') THEN
          ALTER TABLE items ADD COLUMN lot_date TEXT DEFAULT NULL;
        END IF;
      END $$
    `);
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'items' AND column_name = 'external_code') THEN
          ALTER TABLE items ADD COLUMN external_code TEXT UNIQUE DEFAULT NULL;
        END IF;
      END $$
    `);
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'items' AND column_name = 'rex') THEN
          ALTER TABLE items ADD COLUMN rex TEXT DEFAULT NULL;
        END IF;
      END $$
    `);
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'items' AND column_name = 'po_label_ap') THEN
          ALTER TABLE items ADD COLUMN po_label_ap BOOLEAN DEFAULT NULL;
        END IF;
      END $$
    `);
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'items' AND column_name = 'po_label_mixing') THEN
          ALTER TABLE items ADD COLUMN po_label_mixing BOOLEAN DEFAULT NULL;
        END IF;
      END $$
    `);
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'items' AND column_name = 'po_lane') THEN
          ALTER TABLE items ADD COLUMN po_lane TEXT DEFAULT NULL;
        END IF;
      END $$
    `);
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'items' AND column_name = 'is_mixing') THEN
          ALTER TABLE items ADD COLUMN is_mixing BOOLEAN DEFAULT NULL;
        END IF;
      END $$
    `);
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'items' AND column_name = 'unit_label') THEN
          ALTER TABLE items ADD COLUMN unit_label TEXT DEFAULT NULL;
        END IF;
      END $$
    `);
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'items' AND column_name = 'catalyst_percent') THEN
          ALTER TABLE items ADD COLUMN catalyst_percent REAL DEFAULT NULL;
        END IF;
      END $$
    `);
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'items' AND column_name = 'color_label') THEN
          ALTER TABLE items ADD COLUMN color_label TEXT DEFAULT NULL;
        END IF;
      END $$
    `);
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'items' AND column_name = 'hide_from_material_usage'
        ) THEN
          ALTER TABLE items ADD COLUMN hide_from_material_usage BOOLEAN NOT NULL DEFAULT FALSE;
        END IF;
      END $$
    `);
    console.log("Items table ready");

    await client.query(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      )
    `);
    await client.query(`
      INSERT INTO settings (key, value) VALUES ('next_id', '1')
      ON CONFLICT (key) DO NOTHING
    `);
    await client.query(`
      INSERT INTO settings (key, value) VALUES ('min_quantity', '30')
      ON CONFLICT (key) DO NOTHING
    `);
    console.log("Settings table ready");

    await client.query(`
      CREATE TABLE IF NOT EXISTS audit_log (
        id SERIAL PRIMARY KEY,
        action TEXT NOT NULL,
        "itemId" TEXT,
        "userName" TEXT NOT NULL,
        details TEXT,
        timestamp TEXT NOT NULL
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_audit_log_timestamp ON audit_log (timestamp)
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_audit_log_action ON audit_log (action)
    `);
    console.log("Audit log table ready");

    // Idempotency keys for check-in/out (and related) quantity updates.
    // Prevents duplicate inventory + audit rows when the client retries
    // after a dropped response or offline-queue replay.
    await client.query(`
      CREATE TABLE IF NOT EXISTS processed_transactions (
        transaction_id TEXT PRIMARY KEY,
        item_id TEXT,
        action TEXT,
        user_name TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_processed_transactions_created
      ON processed_transactions (created_at)
    `);
    console.log("Processed transactions table ready");

    await client.query(`
      CREATE TABLE IF NOT EXISTS login_log (
        id SERIAL PRIMARY KEY,
        user_name TEXT NOT NULL,
        logged_in_at TEXT NOT NULL
      )
    `);
    console.log("Login log table ready");

    await client.query(`
      CREATE TABLE IF NOT EXISTS app_users (
        id SERIAL PRIMARY KEY,
        user_name TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user',
        must_change_password BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'app_users' AND column_name = 'must_change_password'
        ) THEN
          ALTER TABLE app_users ADD COLUMN must_change_password BOOLEAN NOT NULL DEFAULT TRUE;
        END IF;
      END $$
    `);
    await this._migrateAppUserPasswordHashes(client);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_app_users_user_name ON app_users (user_name)
    `);
    console.log("App users table ready");

    await client.query(`
      CREATE TABLE IF NOT EXISTS orders (
        id SERIAL PRIMARY KEY,
        po_number TEXT NOT NULL,
        placed_at TEXT NOT NULL,
        lead_time_days INTEGER NOT NULL DEFAULT 5,
        status TEXT NOT NULL DEFAULT 'open',
        created_by TEXT DEFAULT NULL
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_orders_placed_at ON orders (placed_at)
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS order_lines (
        id SERIAL PRIMARY KEY,
        order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        item_id TEXT NOT NULL,
        quantity INTEGER NOT NULL DEFAULT 0
      )
    `);
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'order_lines' AND column_name = 'received_quantity') THEN
          ALTER TABLE order_lines ADD COLUMN received_quantity INTEGER NOT NULL DEFAULT 0;
        END IF;
      END $$
    `);
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'order_lines' AND column_name = 'received_at') THEN
          ALTER TABLE order_lines ADD COLUMN received_at TEXT DEFAULT NULL;
        END IF;
      END $$
    `);
    await client.query(`
      DO $$ BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'items' AND column_name = 'quantity' AND udt_name = 'int4'
        ) THEN
          ALTER TABLE items ALTER COLUMN quantity TYPE REAL USING quantity::real;
        END IF;
      END $$
    `);
    await client.query(`
      DO $$ BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'order_lines' AND column_name = 'quantity' AND udt_name = 'int4'
        ) THEN
          ALTER TABLE order_lines ALTER COLUMN quantity TYPE REAL USING quantity::real;
        END IF;
        IF EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'order_lines' AND column_name = 'received_quantity' AND udt_name = 'int4'
        ) THEN
          ALTER TABLE order_lines ALTER COLUMN received_quantity TYPE REAL USING received_quantity::real;
        END IF;
      END $$
    `);
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'order_lines' AND column_name = 'job_name') THEN
          ALTER TABLE order_lines ADD COLUMN job_name TEXT NOT NULL DEFAULT '';
        END IF;
      END $$
    `);
    // Persist job numbers per item so the app can show job history for custom colors.
    await client.query(`
      CREATE TABLE IF NOT EXISTS item_job_history (
        item_id TEXT NOT NULL,
        job_name TEXT NOT NULL,
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        PRIMARY KEY (item_id, job_name)
      )
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS job_photos (
        id SERIAL PRIMARY KEY,
        job_name TEXT NOT NULL,
        caption TEXT NOT NULL DEFAULT '',
        mime TEXT NOT NULL DEFAULT 'image/jpeg',
        bytes BYTEA NOT NULL,
        uploaded_by TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_job_photos_job_name ON job_photos (job_name)
    `);
    console.log("Orders tables ready");

    await client.query(`
      CREATE TABLE IF NOT EXISTS material_usage (
        id SERIAL PRIMARY KEY,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        entry_date TEXT NOT NULL,
        entry_time TEXT NOT NULL,
        job_name TEXT NOT NULL DEFAULT '',
        item_id TEXT NOT NULL,
        color_name TEXT NOT NULL DEFAULT '',
        qty_gallons REAL NOT NULL,
        catalyst_gallons REAL NOT NULL,
        catalyst_oz REAL,
        catalyzed_confirmed BOOLEAN DEFAULT FALSE,
        catalyzed_confirmed_at TIMESTAMPTZ,
        booth TEXT NOT NULL,
        user_name TEXT NOT NULL DEFAULT ''
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_material_usage_entry_date ON material_usage (entry_date)
    `);
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'material_usage' AND column_name = 'catalyst_oz') THEN
          ALTER TABLE material_usage ADD COLUMN catalyst_oz REAL;
        END IF;
      END $$
    `);
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'material_usage' AND column_name = 'material_type') THEN
          ALTER TABLE material_usage ADD COLUMN material_type TEXT;
        END IF;
      END $$
    `);
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'material_usage' AND column_name = 'cup_gun') THEN
          ALTER TABLE material_usage ADD COLUMN cup_gun BOOLEAN DEFAULT FALSE;
        END IF;
      END $$
    `);
    console.log("Material usage table ready");

    await client.query(`
      CREATE TABLE IF NOT EXISTS waste_tracking (
        id SERIAL PRIMARY KEY,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        entry_date TEXT NOT NULL,
        user_name TEXT NOT NULL DEFAULT '',
        paint_inches REAL NOT NULL DEFAULT 0,
        clear_toner_inches REAL NOT NULL DEFAULT 0,
        primer_inches REAL NOT NULL DEFAULT 0,
        acetone_inches REAL NOT NULL DEFAULT 0,
        paint_gallons REAL NOT NULL DEFAULT 0,
        clear_toner_gallons REAL NOT NULL DEFAULT 0,
        primer_gallons REAL NOT NULL DEFAULT 0,
        acetone_gallons REAL NOT NULL DEFAULT 0
      )
    `);
    console.log("Waste tracking table ready");
    await client.query(`
      CREATE TABLE IF NOT EXISTS production_schedules (
        id SERIAL PRIMARY KEY,
        uploaded_at TIMESTAMPTZ DEFAULT NOW(),
        uploaded_by TEXT NOT NULL DEFAULT '',
        filename TEXT NOT NULL DEFAULT '',
        csv_text TEXT NOT NULL DEFAULT '',
        rows jsonb NOT NULL DEFAULT '[]'::jsonb,
        week_totals jsonb NOT NULL DEFAULT '{}'::jsonb
      )
    `);
    console.log("Production schedules table ready");
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'waste_tracking' AND column_name = 'admin_seen_at'
        ) THEN
          ALTER TABLE waste_tracking ADD COLUMN admin_seen_at TIMESTAMPTZ DEFAULT NULL;
          -- Existing rows are not new alerts
          UPDATE waste_tracking SET admin_seen_at = NOW() WHERE admin_seen_at IS NULL;
        END IF;
      END $$
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS lineup (
        id SERIAL PRIMARY KEY,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        job_name TEXT NOT NULL DEFAULT '',
        color_name TEXT NOT NULL DEFAULT '',
        material_type TEXT NOT NULL DEFAULT '',
        item_id TEXT DEFAULT NULL,
        item_type TEXT NOT NULL DEFAULT '',
        cars_qty REAL NOT NULL DEFAULT 0,
        laps INTEGER NOT NULL DEFAULT 1,
        cart_number TEXT NOT NULL DEFAULT '',
        user_name TEXT NOT NULL DEFAULT ''
      )
    `);
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'lineup' AND column_name = 'material_type'
        ) THEN
          ALTER TABLE lineup ADD COLUMN material_type TEXT NOT NULL DEFAULT '';
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'lineup' AND column_name = 'item_id'
        ) THEN
          ALTER TABLE lineup ADD COLUMN item_id TEXT DEFAULT NULL;
        END IF;
      END $$
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS lineup_mixed (
        lineup_id INTEGER NOT NULL REFERENCES lineup(id) ON DELETE CASCADE,
        user_name TEXT NOT NULL DEFAULT '',
        mixed_at TIMESTAMPTZ DEFAULT NOW(),
        PRIMARY KEY (lineup_id, user_name)
      )
    `);
    console.log("Lineup table ready");

    await client.query(`
      CREATE TABLE IF NOT EXISTS app_feedback (
        id SERIAL PRIMARY KEY,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        user_name TEXT NOT NULL DEFAULT '',
        message TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'feedback',
        status TEXT NOT NULL DEFAULT 'pending',
        platform TEXT DEFAULT '',
        closed_at TIMESTAMPTZ DEFAULT NULL,
        closed_by TEXT DEFAULT NULL
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_app_feedback_status ON app_feedback (status)
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_app_feedback_user ON app_feedback (user_name)
    `);
    console.log("App feedback table ready");

    const userMessages = require("./userMessages");
    await userMessages.ensureUserMessageTables(this.pool);
    console.log("User messages table ready");

    const stainStore = require("./stainFormulasStore");
    await stainStore.ensureStainTables(this.pool);
    await stainStore.seedDemoFormula(this.pool);

    const itemDocs = require("./itemDocs");
    await itemDocs.ensureItemDocTables(this.pool);
    console.log("Safety sheet tables ready");
  }

  async getAllItems() {
    const result = await this.pool.query("SELECT * FROM items ORDER BY id");
    return result.rows.map(normalizeItemPoFields);
  }

  async getItem(itemId) {
    const raw = itemId != null ? String(itemId).trim() : "";
    if (!raw) return null;

    // First try direct match on id or external_code
    let result = await this.pool.query(
      `SELECT * FROM items
       WHERE id = $1 OR external_code = $1
          OR lower(id) = lower($1) OR lower(COALESCE(external_code, '')) = lower($1)
       LIMIT 1`,
      [raw],
    );
    if (result.rows[0]) return normalizeItemPoFields(result.rows[0]);

    // If not found, and a global paint suffix is configured, try stripping it
    const suffix = await this.getSetting("paint_external_suffix");
    const trimmedSuffix = suffix != null ? String(suffix).trim() : "";
    if (trimmedSuffix && raw.toLowerCase().endsWith(trimmedSuffix.toLowerCase())) {
      const base = raw.slice(0, -trimmedSuffix.length);
      if (base) {
        result = await this.pool.query(
          `SELECT * FROM items
           WHERE id = $1 OR external_code = $1
              OR lower(id) = lower($1) OR lower(COALESCE(external_code, '')) = lower($1)
           LIMIT 1`,
          [base],
        );
        if (result.rows[0]) return normalizeItemPoFields(result.rows[0]);
      }
    }

    return null;
  }

  async addItem(item) {
    const now = new Date().toISOString();
    const DEFAULT_UNIT_PRICE = 55.56;
    let price = DEFAULT_UNIT_PRICE;
    if (item.price != null && item.price !== "") {
      const n = Number(item.price);
      if (!Number.isNaN(n) && n >= 0) price = n;
    }
    const allowedTypes = ["paint", "primer", "clear", "stain", "dye", "catalyst", "custom_paint", "custom_stain", "precat"];
    const type = item.type && allowedTypes.includes(String(item.type).toLowerCase())
      ? String(item.type).toLowerCase()
      : null;
    const displayOrder = item.display_order != null && !isNaN(Number(item.display_order)) ? Number(item.display_order) : 0;
    const hexColor = item.hex_color != null && String(item.hex_color).trim() !== "" ? String(item.hex_color).trim() : null;
    const lotDate =
      item.lot_date != null && String(item.lot_date).trim() !== ""
        ? String(item.lot_date).trim()
        : null;
    let recycleDate =
      item.recycle_date != null && String(item.recycle_date).trim() !== ""
        ? String(item.recycle_date).trim()
        : null;
    const isCustomType = type === "custom_paint" || type === "custom_stain";
    if (isCustomType) {
      const effectiveLot = lotDate || new Date().toISOString().slice(0, 10);
      recycleDate = Database.recycleDueDateFromLotDate(effectiveLot);
    }
    let externalCode = item.external_code != null && String(item.external_code).trim() !== ""
      ? String(item.external_code).trim()
      : null;
    // If no explicit external code provided and this is a paint/custom_paint,
    // auto-derive one from the global suffix setting: <id><suffix>.
    if (!externalCode && (type === "paint" || type === "custom_paint" || type === "precat")) {
      const suffix = await this.getSetting("paint_external_suffix");
      const trimmed = suffix != null ? String(suffix).trim() : "";
      if (trimmed) {
        externalCode = String(item.id).trim() + trimmed;
      }
    }
    const isMixing =
      item.is_mixing === true || item.is_mixing === false
        ? item.is_mixing
        : true;
    const rex =
      item.rex != null && String(item.rex).trim() !== ""
        ? String(item.rex).trim()
        : null;
    const unitLabel =
      item.unit_label != null && String(item.unit_label).trim() !== ""
        ? String(item.unit_label).trim()
        : null;
    let catalystPercent = null;
    if (item.catalyst_percent != null && item.catalyst_percent !== "") {
      const n = Number(item.catalyst_percent);
      if (Number.isFinite(n) && n >= 0) catalystPercent = n;
    }
    const colorLabel =
      item.color_label != null && String(item.color_label).trim() !== ""
        ? String(item.color_label).trim()
        : null;
    try {
      // Pre-check duplicate name (case-insensitive)
      const nameTrim = item.name != null ? String(item.name).trim() : "";
      if (nameTrim) {
        const dupName = await this.pool.query(
          `SELECT id FROM items WHERE LOWER(TRIM(name)) = LOWER($1) LIMIT 1`,
          [nameTrim],
        );
        if (dupName.rows.length > 0) {
          return {
            success: false,
            error: "An item with this name already exists.",
          };
        }
      }
      await this.pool.query(
        `INSERT INTO items (id, name, quantity, description, location, "lastScanned", "lastScannedBy", "createdAt", "updatedAt", "minQuantity", price, "type", "display_order", hex_color, lot_date, recycle_date, external_code, rex, is_mixing, unit_label, catalyst_percent, color_label)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)`,
        [
          item.id,
          item.name,
          item.quantity || 0,
          item.description || "",
          item.location || "",
          item.lastScanned || now,
          item.lastScannedBy || "",
          item.createdAt || now,
          now,
          item.minQuantity != null ? item.minQuantity : null,
          price,
          type,
          displayOrder,
          hexColor,
          isCustomType ? lotDate || new Date().toISOString().slice(0, 10) : lotDate,
          recycleDate,
          externalCode,
          rex,
          isMixing,
          unitLabel,
          catalystPercent,
          colorLabel,
        ],
      );
      const hideFromMu =
        item.hide_from_material_usage === true ||
        item.hide_from_material_usage === "true" ||
        item.hide_from_material_usage === 1;
      if (hideFromMu) {
        await this.pool.query(
          `UPDATE items SET hide_from_material_usage = TRUE WHERE id = $1`,
          [item.id],
        );
      }
    } catch (e) {
      // Friendly duplicate messages for UI
      if (e && e.code === "23505") {
        const msg = e.detail || e.message || "";
        if (msg.includes("(id)")) {
          return { success: false, error: "An item with this Paint ID already exists." };
        }
        if (msg.includes("(external_code)")) {
          return { success: false, error: "Another item already uses this external code." };
        }
        return { success: false, error: "An item with this ID or external code already exists." };
      }
      console.error("DB addItem error:", e);
      return { success: false, error: "Failed to add item." };
    }
    return {
      success: true,
      item: normalizeItemPoFields({
        ...item,
        updatedAt: now,
        price,
        type,
        display_order: displayOrder,
        hex_color: hexColor,
        lot_date: isCustomType ? lotDate || new Date().toISOString().slice(0, 10) : lotDate,
        recycle_date: recycleDate,
        external_code: externalCode,
        rex,
        is_mixing: isMixing,
        unit_label: unitLabel,
        catalyst_percent: catalystPercent,
        color_label: colorLabel,
        hide_from_material_usage:
          item.hide_from_material_usage === true ||
          item.hide_from_material_usage === "true" ||
          item.hide_from_material_usage === 1,
      }),
    };
  }

  async updateItem(itemId, updates) {
    const now = new Date().toISOString();
    const validColumns = [
      "name",
      "quantity",
      "description",
      "location",
      "lastScanned",
      "lastScannedBy",
      "createdAt",
      "updatedAt",
      "minQuantity",
      "price",
      "type",
      "display_order",
      "hex_color",
      "recycle_date",
      "lot_date",
      "external_code",
      "rex",
      "is_mixing",
      "unit_label",
      "catalyst_percent",
      "color_label",
      "hide_from_material_usage",
      // Legacy PO fields (kept for backward compatibility)
      "po_label_ap",
      "po_label_mixing",
    ];
    const fields = [];
    const values = [];
    let paramIndex = 1;

    Object.keys(updates).forEach((key) => {
      if (key !== "id" && key !== "userName" && validColumns.includes(key)) {
        const col =
          key === "lastScanned" ||
          key === "lastScannedBy" ||
          key === "createdAt" ||
          key === "updatedAt" ||
          key === "minQuantity" ||
          key === "type" ||
          key === "display_order" ||
          key === "hex_color" ||
          key === "recycle_date"
            ? `"${key}"`
            : key;
        fields.push(`${col} = $${paramIndex}`);
        if (key === "price") {
          const DEFAULT_UNIT_PRICE = 55.56;
          const v = updates[key];
          if (v == null || v === "") {
            values.push(DEFAULT_UNIT_PRICE);
          } else {
            const n = Number(v);
            values.push(Number.isNaN(n) || n < 0 ? DEFAULT_UNIT_PRICE : n);
          }
        } else if (key === "type") {
          const v = updates[key];
          const allowed = ["paint", "primer", "clear", "stain", "dye", "catalyst", "custom_paint", "custom_stain", "precat"];
          values.push(v && allowed.includes(String(v).toLowerCase()) ? String(v).toLowerCase() : null);
        } else if (key === "display_order") {
          const v = updates[key];
          values.push(v == null || v === "" ? 0 : (isNaN(Number(v)) ? 0 : Number(v)));
        } else if (key === "hex_color") {
          const v = updates[key];
          values.push(v != null && String(v).trim() !== "" ? String(v).trim() : null);
        } else if (key === "recycle_date") {
          const v = updates[key];
          values.push(v != null && String(v).trim() !== "" ? String(v).trim() : null);
        } else if (key === "lot_date") {
          const v = updates[key];
          values.push(v != null && String(v).trim() !== "" ? String(v).trim() : null);
        } else if (key === "external_code") {
          const v = updates[key];
          values.push(v != null && String(v).trim() !== "" ? String(v).trim() : null);
        } else if (key === "rex") {
          const v = updates[key];
          values.push(v != null && String(v).trim() !== "" ? String(v).trim() : null);
        } else if (key === "is_mixing") {
          const v = updates[key];
          if (v === true || v === false) values.push(v);
          else if (v === "true" || v === 1 || v === "1") values.push(true);
          else if (v === "false" || v === 0 || v === "0") values.push(false);
          else values.push(null);
        } else if (key === "unit_label") {
          const v = updates[key];
          values.push(
            v != null && String(v).trim() !== "" ? String(v).trim() : null,
          );
        } else if (key === "catalyst_percent") {
          const v = updates[key];
          if (v == null || v === "") values.push(null);
          else {
            const n = Number(v);
            values.push(Number.isFinite(n) && n >= 0 ? n : null);
          }
        } else if (key === "color_label") {
          const v = updates[key];
          values.push(
            v != null && String(v).trim() !== "" ? String(v).trim() : null,
          );
        } else if (key === "hide_from_material_usage") {
          const v = updates[key];
          if (v === true || v === false) values.push(v);
          else if (v === "true" || v === 1 || v === "1") values.push(true);
          else if (v === "false" || v === 0 || v === "0") values.push(false);
          else values.push(false);
        } else if (key === "po_label_ap" || key === "po_label_mixing") {
          const v = updates[key];
          if (v === true || v === false) values.push(v);
          else if (v === "true" || v === 1 || v === "1") values.push(true);
          else if (v === "false" || v === 0 || v === "0") values.push(false);
          else values.push(null);
        } else {
          values.push(updates[key]);
        }
        paramIndex++;
      }
    });

    fields.push(`"updatedAt" = $${paramIndex}`);
    values.push(now);
    paramIndex++;
    const idForWhere = String(itemId).trim();
    values.push(idForWhere);

    try {
      if (
        Object.prototype.hasOwnProperty.call(updates, "name") &&
        updates.name != null &&
        String(updates.name).trim() !== ""
      ) {
        const nameTrim = String(updates.name).trim();
        const dupName = await this.pool.query(
          `SELECT id FROM items
           WHERE LOWER(TRIM(name)) = LOWER($1) AND id <> $2
           LIMIT 1`,
          [nameTrim, idForWhere],
        );
        if (dupName.rows.length > 0) {
          return {
            success: false,
            error: "Another item already uses this name.",
          };
        }
      }

      const result = await this.pool.query(
        `UPDATE items SET ${fields.join(", ")} WHERE id = $${paramIndex}`,
        values,
      );

      if (result.rowCount === 0) {
        return { success: false, error: "Item not found" };
      }
    } catch (e) {
      if (e && e.code === "23505") {
        const msg = e.detail || e.message || "";
        if (msg.includes("(external_code)")) {
          return {
            success: false,
            error: "Another item already uses this external code.",
          };
        }
        if (msg.includes("(id)")) {
          return {
            success: false,
            error: "Another item already uses this Paint ID.",
          };
        }
        return {
          success: false,
          error: "Update conflicts with an existing item.",
        };
      }
      console.error("DB updateItem error:", e);
      return { success: false, error: "Failed to update item." };
    }

    const item = await this.getItem(idForWhere);
    return { success: true, item };
  }

  // AP vs mixing is now handled via boolean is_mixing.

  async deleteItem(itemId) {
    const result = await this.pool.query("DELETE FROM items WHERE id = $1", [
      itemId,
    ]);
    return { success: result.rowCount > 0 };
  }

  async updateItemId(oldId, newId) {
    try {
      const result = await this.pool.query(
        'UPDATE items SET id = $1, "updatedAt" = $2 WHERE id = $3',
        [newId, new Date().toISOString(), oldId],
      );
      if (result.rowCount === 0) {
        return { success: false, error: "Item not found" };
      }
      return { success: true, itemId: newId };
    } catch (e) {
      if (e && e.code === "23505") {
        return {
          success: false,
          error: `ID ${newId} is already in use by another paint.`,
        };
      }
      console.error("DB updateItemId error:", e);
      return { success: false, error: "Failed to change paint ID." };
    }
  }

  async getNextIdNumber() {
    const result = await this.pool.query(
      "SELECT value FROM settings WHERE key = $1",
      ["next_id"],
    );
    const value = result.rows[0]?.value || "1";
    return parseInt(value, 10);
  }

  async setNextIdNumber(number) {
    await this.pool.query(
      `INSERT INTO settings (key, value) VALUES ('next_id', $1)
       ON CONFLICT (key) DO UPDATE SET value = $1`,
      [String(number)],
    );
    return { success: true };
  }

  async getSetting(key) {
    const result = await this.pool.query(
      "SELECT value FROM settings WHERE key = $1",
      [key],
    );
    return result.rows[0]?.value ?? null;
  }

  async setSetting(key, value) {
    await this.pool.query(
      `INSERT INTO settings (key, value) VALUES ($1, $2)
       ON CONFLICT (key) DO UPDATE SET value = $2`,
      [key, String(value)],
    );
    return { success: true };
  }

  async addAuditLog(action, itemId, userName, details) {
    const result = await this.pool.query(
      `INSERT INTO audit_log (action, "itemId", "userName", details, timestamp)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [
        action,
        itemId || null,
        userName,
        JSON.stringify(details || {}),
        new Date().toISOString(),
      ],
    );
    return { success: true, id: result.rows[0].id };
  }

  /**
   * Claim an idempotency key. Returns { claimed: true } if this is the first
   * time we've seen the id, or { claimed: false } if it was already processed.
   * Empty/missing ids are treated as always-claimed (no-op protection off).
   */
  async claimTransactionId(transactionId, itemId, action, userName) {
    const id = transactionId != null ? String(transactionId).trim() : "";
    if (!id) return { claimed: true, skipped: true };
    try {
      await this.pool.query(
        `INSERT INTO processed_transactions
           (transaction_id, item_id, action, user_name)
         VALUES ($1, $2, $3, $4)`,
        [
          id,
          itemId != null ? String(itemId) : null,
          action != null ? String(action) : null,
          userName != null ? String(userName) : null,
        ],
      );
      return { claimed: true };
    } catch (error) {
      if (error && error.code === "23505") {
        return { claimed: false };
      }
      throw error;
    }
  }

  async releaseTransactionId(transactionId) {
    const id = transactionId != null ? String(transactionId).trim() : "";
    if (!id) return;
    await this.pool.query(
      `DELETE FROM processed_transactions WHERE transaction_id = $1`,
      [id],
    );
  }

  async getAuditLogs(limit = 100, itemId = null) {
    const who = itemId != null ? String(itemId).trim() : "";
    const result = who
      ? await this.pool.query(
          `SELECT * FROM audit_log WHERE "itemId" = $1 ORDER BY timestamp DESC LIMIT $2`,
          [who, limit],
        )
      : await this.pool.query(
          "SELECT * FROM audit_log ORDER BY timestamp DESC LIMIT $1",
          [limit],
        );
    return result.rows.map((row) => ({
      ...row,
      details:
        typeof row.details === "string"
          ? JSON.parse(row.details || "{}")
          : row.details || {},
    }));
  }

  async addLoginLog(userName) {
    const trimmed = String(userName ?? "").trim();
    if (!trimmed) return { success: false, error: "userName required" };
    const result = await this.pool.query(
      `INSERT INTO login_log (user_name, logged_in_at)
       VALUES ($1, $2) RETURNING id, user_name, logged_in_at`,
      [trimmed, new Date().toISOString()],
    );
    return { success: true, entry: result.rows[0] };
  }

  async getLoginLogs(limit = 500) {
    const result = await this.pool.query(
      `SELECT id, user_name, logged_in_at
       FROM login_log
       ORDER BY logged_in_at DESC
       LIMIT $1`,
      [limit],
    );
    return result.rows;
  }

  /**
   * Combined activity for one app user: logins, inventory audits, material usage.
   * @param {{ userName: string, range?: 'day'|'week'|'month'|'all', q?: string, limit?: number }}
   */
  async getUserActivity({
    userName,
    range = "week",
    q = "",
    limit = 400,
  } = {}) {
    const name = String(userName || "").trim();
    if (!name) return { activities: [], range: "all", userName: "" };

    const lower = name.toLowerCase();
    const aliases = new Set([lower]);
    if (lower === "admin123" || lower === "admin") {
      aliases.add("admin");
      aliases.add("admin123");
    }
    const aliasList = [...aliases];

    const rangeKey = String(range || "week").toLowerCase();
    let sinceIso = null;
    const now = Date.now();
    if (rangeKey === "day") sinceIso = new Date(now - 1 * 86400000).toISOString();
    else if (rangeKey === "week")
      sinceIso = new Date(now - 7 * 86400000).toISOString();
    else if (rangeKey === "month")
      sinceIso = new Date(now - 30 * 86400000).toISOString();
    // all → no since filter

    const lim = Math.min(Math.max(parseInt(limit, 10) || 400, 1), 1000);
    const query = String(q || "").trim().toLowerCase();

    const nameMatchSql = (col) =>
      `LOWER(TRIM(COALESCE(${col}, ''))) = ANY($1::text[])`;

    const auditParams = [aliasList];
    let auditSince = "";
    if (sinceIso) {
      auditParams.push(sinceIso);
      auditSince = ` AND timestamp >= $${auditParams.length}`;
    }
    auditParams.push(lim);

    const loginParams = [aliasList];
    let loginSince = "";
    if (sinceIso) {
      loginParams.push(sinceIso);
      loginSince = ` AND logged_in_at >= $${loginParams.length}`;
    }
    loginParams.push(lim);

    const muParams = [aliasList];
    let muSince = "";
    if (sinceIso) {
      const sinceDate = sinceIso.slice(0, 10);
      muParams.push(sinceDate);
      muSince = ` AND entry_date IS NOT NULL AND TRIM(entry_date) >= $${muParams.length}`;
    }
    muParams.push(lim);

    const [auditRes, loginRes, muRes] = await Promise.all([
      this.pool.query(
        `SELECT a.id, a.action, a."itemId" AS item_id, i.name AS item_name,
                a."userName" AS user_name, a.details, a.timestamp
         FROM audit_log a
         LEFT JOIN items i ON i.id = a."itemId"
         WHERE ${nameMatchSql('a."userName"')}
           ${auditSince}
         ORDER BY a.timestamp DESC
         LIMIT $${auditParams.length}`,
        auditParams,
      ),
      this.pool.query(
        `SELECT id, user_name, logged_in_at
         FROM login_log
         WHERE ${nameMatchSql("user_name")}
           ${loginSince}
         ORDER BY logged_in_at DESC
         LIMIT $${loginParams.length}`,
        loginParams,
      ),
      this.pool.query(
        `SELECT id, user_name, entry_date, entry_time, job_name, item_id,
                color_name, material_type, qty_gallons, booth
         FROM material_usage
         WHERE ${nameMatchSql("user_name")}
           ${muSince}
         ORDER BY entry_date DESC NULLS LAST, entry_time DESC NULLS LAST, id DESC
         LIMIT $${muParams.length}`,
        muParams,
      ),
    ]);

    const activities = [];

    for (const row of auditRes.rows) {
      let details = row.details;
      if (typeof details === "string") {
        try {
          details = JSON.parse(details || "{}");
        } catch {
          details = {};
        }
      }
      details = details || {};
      const actionType = details._actionType || row.action || "";
      const qty =
        details.quantityChange != null
          ? Number(details.quantityChange)
          : details.quantity != null
            ? Number(details.quantity)
            : null;
      const bits = [];
      const itemLabel = String(
        details.name ||
          details.itemName ||
          details.item_name ||
          row.item_name ||
          "",
      ).trim();
      if (itemLabel) bits.push(itemLabel);
      else if (row.item_id) bits.push(String(row.item_id));
      if (Number.isFinite(qty) && qty !== 0) {
        bits.push(`${Math.abs(qty)} gal`);
      }
      if (details.oldLocation || details.newLocation) {
        bits.push(
          `${details.oldLocation || "—"} → ${details.newLocation || "—"}`,
        );
      } else if (details.location) {
        bits.push(String(details.location));
      }
      if (details.job_name || details.jobName) {
        bits.push(`Job ${details.job_name || details.jobName}`);
      }
      const title = String(actionType || row.action || "Update")
        .replace(/_/g, " ")
        .replace(/\b\w/g, (c) => c.toUpperCase());
      activities.push({
        id: `audit-${row.id}`,
        kind: "audit",
        timestamp: row.timestamp,
        action: row.action,
        actionType,
        title,
        detail: bits.join(" · "),
        itemId: row.item_id || null,
        searchText: [
          title,
          row.action,
          actionType,
          row.item_id,
          itemLabel,
          bits.join(" "),
          JSON.stringify(details),
        ]
          .join(" ")
          .toLowerCase(),
      });
    }

    for (const row of loginRes.rows) {
      activities.push({
        id: `login-${row.id}`,
        kind: "login",
        timestamp: row.logged_in_at,
        action: "login",
        actionType: "login",
        title: "Signed in",
        detail: "",
        itemId: null,
        searchText: "signed in login",
      });
    }

    for (const row of muRes.rows) {
      const ts =
        materialUsageTimestamp(row.entry_date, row.entry_time) ||
        row.created_at ||
        null;
      const gal = Number(row.qty_gallons) || 0;
      const bits = [
        row.color_name || row.item_id || "Material",
        gal ? `${gal} gal` : null,
        row.booth || null,
        row.job_name ? `Job ${row.job_name}` : null,
      ].filter(Boolean);
      activities.push({
        id: `mu-${row.id}`,
        kind: "material_usage",
        timestamp: ts,
        action: "material_usage",
        actionType: "material_usage",
        title: "Material usage",
        detail: bits.join(" · "),
        itemId: row.item_id || null,
        searchText: bits.join(" ").toLowerCase(),
      });
    }

    activities.sort((a, b) => {
      const ta = new Date(a.timestamp).getTime() || 0;
      const tb = new Date(b.timestamp).getTime() || 0;
      return tb - ta;
    });

    const filtered = query
      ? activities.filter((a) =>
          String(a.searchText || `${a.title} ${a.detail}`).includes(query),
        )
      : activities;

    return {
      userName: name,
      range: rangeKey === "day" || rangeKey === "week" || rangeKey === "month"
        ? rangeKey
        : "all",
      since: sinceIso,
      count: filtered.length,
      activities: filtered.slice(0, lim).map(({ searchText, ...rest }) => rest),
    };
  }

  _mapFeedbackRow(row) {
    if (!row) return null;
    return {
      id: row.id,
      createdAt: row.created_at,
      userName: String(row.user_name || "").trim().toLowerCase() === "admin123" ? "ADMIN" : row.user_name,
      message: row.message,
      category: row.category || "feedback",
      status: row.status || "pending",
      platform: row.platform || "",
      closedAt: row.closed_at,
      closedBy: String(row.closed_by || "").trim().toLowerCase() === "admin123" ? "ADMIN" : row.closed_by,
    };
  }

  async createAppFeedback({
    userName,
    message,
    category = "feedback",
    platform = "",
  } = {}) {
    const body = String(message || "").trim();
    if (!body) return { success: false, error: "Message is required" };
    if (body.length > 5000) {
      return { success: false, error: "Message is too long (max 5000 characters)" };
    }
    const who = String(userName || "").trim() || "Anonymous";
    const cat = String(category || "feedback")
      .trim()
      .toLowerCase();
    const allowed = new Set(["feedback", "bug", "issue", "tip"]);
    const categoryVal = allowed.has(cat) ? cat : "feedback";
    const result = await this.pool.query(
      `INSERT INTO app_feedback (user_name, message, category, status, platform)
       VALUES ($1, $2, $3, 'pending', $4)
       RETURNING *`,
      [who, body, categoryVal, String(platform || "").trim()],
    );
    return { success: true, entry: this._mapFeedbackRow(result.rows[0]) };
  }

  async listAppFeedback({
    userName = null,
    status = null,
    limit = 200,
    forAdmin = false,
  } = {}) {
    const lim = Math.min(Math.max(parseInt(limit, 10) || 200, 1), 500);
    const params = [];
    const where = [];

    if (!forAdmin) {
      const who = String(userName || "").trim();
      if (!who) return [];
      params.push(who);
      where.push(`LOWER(TRIM(user_name)) = LOWER(TRIM($${params.length}))`);
    }

    const st = status != null ? String(status).trim().toLowerCase() : "";
    if (st === "pending" || st === "closed") {
      params.push(st);
      where.push(`status = $${params.length}`);
    }

    params.push(lim);
    const sql = `
      SELECT * FROM app_feedback
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY
        CASE WHEN status = 'pending' THEN 0 ELSE 1 END,
        created_at DESC
      LIMIT $${params.length}
    `;
    const result = await this.pool.query(sql, params);
    return result.rows.map((r) => this._mapFeedbackRow(r));
  }

  async countPendingAppFeedback() {
    const result = await this.pool.query(
      `SELECT COUNT(*)::int AS n FROM app_feedback WHERE status = 'pending'`,
    );
    return result.rows[0]?.n || 0;
  }

  async updateAppFeedbackStatus(id, { status, closedBy } = {}) {
    const entryId = typeof id === "string" ? parseInt(id, 10) : Number(id);
    if (!Number.isInteger(entryId) || entryId < 1) {
      return { success: false, error: "Invalid id" };
    }
    const next = String(status || "").trim().toLowerCase();
    if (next !== "pending" && next !== "closed") {
      return { success: false, error: "Status must be pending or closed" };
    }
    const closer = String(closedBy || "").trim() || null;
    const result = await this.pool.query(
      next === "closed"
        ? `UPDATE app_feedback
           SET status = 'closed',
               closed_at = NOW(),
               closed_by = $2
           WHERE id = $1
           RETURNING *`
        : `UPDATE app_feedback
           SET status = 'pending',
               closed_at = NULL,
               closed_by = NULL
           WHERE id = $1
           RETURNING *`,
      next === "closed" ? [entryId, closer] : [entryId],
    );
    if (result.rowCount === 0) return { success: false, error: "Not found" };
    return { success: true, entry: this._mapFeedbackRow(result.rows[0]) };
  }

  _isBcryptHash(stored) {
    return typeof stored === "string" && /^\$2[aby]\$/.test(stored);
  }

  _legacySha256(password) {
    return crypto
      .createHash("sha256")
      .update(String(password ?? ""))
      .digest("hex");
  }

  async _hashPassword(password) {
    return bcrypt.hash(String(password ?? ""), BCRYPT_ROUNDS);
  }

  async _verifyPassword(password, storedHash) {
    const pin = String(password ?? "");
    const stored = String(storedHash ?? "");
    if (this._isBcryptHash(stored)) {
      return bcrypt.compare(pin, stored);
    }
    return stored.length > 0 && stored === this._legacySha256(pin);
  }

  _publicAppUser(row) {
    if (!row) return null;
    return {
      id: row.id,
      user_name: row.user_name,
      role: row.role,
      must_change_password: !!row.must_change_password,
      created_at: row.created_at,
    };
  }

  /**
   * Re-hash any leftover plaintext, then drop password_plain so it cannot be
   * read from the database or the API.
   */
  async _migrateAppUserPasswordHashes(client) {
    const col = await client.query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_name = 'app_users' AND column_name = 'password_plain'`,
    );
    if (col.rowCount) {
      const rows = await client.query(
        `SELECT id, password_plain, password_hash FROM app_users`,
      );
      for (const row of rows.rows) {
        const plain =
          row.password_plain != null ? String(row.password_plain).trim() : "";
        if (!plain) continue;
        const nextHash = await this._hashPassword(plain);
        await client.query(
          `UPDATE app_users SET password_hash = $2 WHERE id = $1`,
          [row.id, nextHash],
        );
      }
      await client.query(
        `ALTER TABLE app_users DROP COLUMN IF EXISTS password_plain`,
      );
      console.log("Removed plaintext app user passwords");
    }
  }

  /** Default password for newly created accounts (forced change on first login). */
  static DEFAULT_APP_USER_PASSWORD = "password";

  async listAppUsers() {
    const result = await this.pool.query(
      `SELECT id, user_name, role, must_change_password, created_at
       FROM app_users
       ORDER BY LOWER(user_name) ASC`,
    );
    return result.rows.map((row) => this._publicAppUser(row));
  }

  async createAppUser(userName, password, role = "user") {
    const name = String(userName ?? "").trim();
    const pin =
      String(password ?? "").trim() || Database.DEFAULT_APP_USER_PASSWORD;
    if (!name) return { success: false, error: "userName required" };
    if (pin.length < 3) {
      return { success: false, error: "Password must be at least 3 characters" };
    }
    const requested = String(role || "").toLowerCase();
    const safeRole = requested === "sales" ? "sales" : requested === "admin" ? "admin" : "user";
    try {
      const passwordHash = await this._hashPassword(pin);
      const result = await this.pool.query(
        `INSERT INTO app_users (user_name, password_hash, role, must_change_password)
         VALUES ($1, $2, $3, TRUE)
         RETURNING id, user_name, role, must_change_password, created_at`,
        [name, passwordHash, safeRole],
      );
      return { success: true, user: this._publicAppUser(result.rows[0]) };
    } catch (e) {
      if (e && e.code === "23505") {
        return { success: false, error: "User already exists" };
      }
      throw e;
    }
  }

  async authenticateAppUser(userName, password) {
    const name = String(userName ?? "").trim();
    const pin = String(password ?? "").trim();
    if (!name || !pin) {
      return { success: false, error: "Name and password required" };
    }
    // Legacy admin bootstrap (no row required).
    if (name === "admin123" && pin === "admin123") {
      return {
        success: true,
        user: {
          user_name: "admin123",
          role: "admin",
          must_change_password: false,
        },
      };
    }
    const result = await this.pool.query(
      `SELECT id, user_name, role, password_hash, must_change_password
       FROM app_users
       WHERE LOWER(user_name) = LOWER($1)
       LIMIT 1`,
      [name],
    );
    const row = result.rows[0];
    if (!row) return { success: false, error: "Invalid name or password" };
    const ok = await this._verifyPassword(pin, row.password_hash);
    if (!ok) {
      return { success: false, error: "Invalid name or password" };
    }
    if (!this._isBcryptHash(row.password_hash)) {
      const upgraded = await this._hashPassword(pin);
      await this.pool.query(
        `UPDATE app_users SET password_hash = $2 WHERE id = $1`,
        [row.id, upgraded],
      );
    }
    return {
      success: true,
      user: {
        id: row.id,
        user_name: row.user_name,
        role: row.role,
        must_change_password: !!row.must_change_password,
      },
    };
  }

  async changeAppUserPassword(userName, newPassword) {
    const name = String(userName ?? "").trim();
    const pin = String(newPassword ?? "").trim();
    if (!name) return { success: false, error: "userName required" };
    if (pin.length < 3) {
      return { success: false, error: "Password must be at least 3 characters" };
    }
    if (pin === Database.DEFAULT_APP_USER_PASSWORD) {
      return {
        success: false,
        error: 'Choose a different password than the default "password"',
      };
    }
    if (name.toLowerCase() === "admin123") {
      return { success: false, error: "Cannot change the legacy admin password here" };
    }
    const passwordHash = await this._hashPassword(pin);
    const result = await this.pool.query(
      `UPDATE app_users
       SET password_hash = $2,
           must_change_password = FALSE
       WHERE LOWER(user_name) = LOWER($1)
       RETURNING id, user_name, role, must_change_password, created_at`,
      [name, passwordHash],
    );
    if (!result.rows[0]) {
      return { success: false, error: "User not found" };
    }
    return { success: true, user: this._publicAppUser(result.rows[0]) };
  }

  /** Admin reset: back to default "password" and force change on next login. */
  async resetAppUserPassword(userName) {
    const name = String(userName ?? "").trim();
    if (!name) return { success: false, error: "userName required" };
    if (name.toLowerCase() === "admin123") {
      return { success: false, error: "Cannot reset the legacy admin password here" };
    }
    const pin = Database.DEFAULT_APP_USER_PASSWORD;
    const passwordHash = await this._hashPassword(pin);
    const result = await this.pool.query(
      `UPDATE app_users
       SET password_hash = $2,
           must_change_password = TRUE
       WHERE LOWER(user_name) = LOWER($1)
       RETURNING id, user_name, role, must_change_password, created_at`,
      [name, passwordHash],
    );
    if (!result.rows[0]) {
      return { success: false, error: "User not found" };
    }
    return { success: true, user: this._publicAppUser(result.rows[0]) };
  }

  async updateAppUserRole(userName, role) {
    const name = String(userName ?? "").trim();
    if (!name) return { success: false, error: "userName required" };
    if (name.toLowerCase() === "admin123") {
      return { success: false, error: "Cannot change the admin account type" };
    }
    const requested = String(role || "").toLowerCase();
    const safeRole = requested === "sales" ? "sales" : requested === "admin" ? "admin" : "user";
    if (safeRole !== "admin") {
      const current = await this.pool.query(
        `SELECT role FROM app_users WHERE LOWER(user_name) = LOWER($1)`,
        [name],
      );
      if (current.rows[0]?.role === "admin") {
        const admins = await this.pool.query(
          `SELECT COUNT(*)::int AS n FROM app_users WHERE role = 'admin'`,
        );
        if ((admins.rows[0]?.n || 0) <= 1) {
          return {
            success: false,
            error: "Keep at least one admin account that can manage roles.",
          };
        }
      }
    }
    const result = await this.pool.query(
      `UPDATE app_users
       SET role = $2
       WHERE LOWER(user_name) = LOWER($1)
       RETURNING id, user_name, role, must_change_password, created_at`,
      [name, safeRole],
    );
    if (!result.rows[0]) {
      return { success: false, error: "User not found" };
    }
    return { success: true, user: this._publicAppUser(result.rows[0]) };
  }

  async deleteAppUser(userName) {
    const name = String(userName ?? "").trim();
    if (!name) return { success: false, error: "userName required" };
    if (name.toLowerCase() === "admin123") {
      return { success: false, error: "Cannot delete the admin account" };
    }
    const result = await this.pool.query(
      `DELETE FROM app_users WHERE LOWER(user_name) = LOWER($1)`,
      [name],
    );
    return { success: true, deleted: result.rowCount || 0 };
  }

  async upsertItemJobHistory(itemId, jobName) {
    const item = itemId != null ? String(itemId).trim() : "";
    const job = jobName != null ? String(jobName).trim() : "";
    if (!item || !job) return { success: false };
    const now = new Date().toISOString();
    await this.pool.query(
      `INSERT INTO item_job_history (item_id, job_name, first_seen_at, last_seen_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (item_id, job_name)
       DO UPDATE SET last_seen_at = EXCLUDED.last_seen_at`,
      [item, job, now, now],
    );
    return { success: true };
  }

  async getItemJobHistoryMap() {
    const result = await this.pool.query(
      `SELECT item_id, job_name, last_seen_at
       FROM item_job_history
       ORDER BY item_id ASC, job_name ASC`,
    );
    const byItem = {};
    for (const row of result.rows) {
      const id = row.item_id;
      const job = row.job_name != null ? String(row.job_name).trim() : "";
      if (!id || !job) continue;
      if (!byItem[id]) byItem[id] = [];
      if (!byItem[id].includes(job)) byItem[id].push(job);
    }
    return byItem;
  }

  /**
   * Backfill job history table from existing order lines (past + present orders).
   * This makes older POs contribute job numbers to the Inventory "Jobs" column.
   */
  async syncItemJobHistoryFromOrderLines() {
    const now = new Date().toISOString();
    const result = await this.pool.query(
      `INSERT INTO item_job_history (item_id, job_name, first_seen_at, last_seen_at)
       SELECT
         TRIM(ol.item_id) AS item_id,
         TRIM(ol.job_name) AS job_name,
         COALESCE(MIN(NULLIF(TRIM(o.placed_at), '')), $1) AS first_seen_at,
         COALESCE(MAX(NULLIF(TRIM(o.placed_at), '')), $1) AS last_seen_at
       FROM order_lines ol
       JOIN orders o ON o.id = ol.order_id
       WHERE TRIM(COALESCE(ol.job_name, '')) <> ''
       GROUP BY TRIM(ol.item_id), TRIM(ol.job_name)
       ON CONFLICT (item_id, job_name)
       DO UPDATE SET
         first_seen_at = LEAST(item_job_history.first_seen_at, EXCLUDED.first_seen_at),
         last_seen_at = GREATEST(item_job_history.last_seen_at, EXCLUDED.last_seen_at)`,
      [now],
    );
    return { success: true, updated: result.rowCount || 0 };
  }

  async createOrder(poNumber, leadTimeDays, lines, createdBy, placedAt = null) {
    let placed;
    if (placedAt && typeof placedAt === "string" && /^\d{4}-\d{2}-\d{2}$/.test(placedAt.trim())) {
      placed = placedAt.trim();
    } else if (placedAt && !Number.isNaN(new Date(placedAt).getTime())) {
      const d = new Date(placedAt);
      const y = d.getUTCFullYear();
      const m = String(d.getUTCMonth() + 1).padStart(2, "0");
      const day = String(d.getUTCDate()).padStart(2, "0");
      placed = `${y}-${m}-${day}`;
    } else {
      const d = new Date();
      placed = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
    }
    const result = await this.pool.query(
      `INSERT INTO orders (po_number, placed_at, lead_time_days, status, created_by)
       VALUES ($1, $2, $3, 'open', $4) RETURNING id`,
      [String(poNumber).trim(), placed, leadTimeDays == null ? 5 : Math.max(0, parseInt(leadTimeDays, 10) || 5), createdBy || null],
    );
    const orderId = result.rows[0].id;
    for (const line of lines || []) {
      const itemId = line.itemId || line.item_id;
      const qty = Math.max(0, parseStoredGallons(line.quantity) || 0);
      if (!itemId || qty <= 0) continue;
      const jobName =
        line.job_name != null
          ? String(line.job_name).trim()
          : line.jobName != null
            ? String(line.jobName).trim()
            : "";
      await this.pool.query(
        `INSERT INTO order_lines (order_id, item_id, quantity, job_name) VALUES ($1, $2, $3, $4)`,
        [orderId, String(itemId).trim(), qty, jobName],
      );
      if (jobName) {
        await this.upsertItemJobHistory(String(itemId).trim(), jobName);
      }
    }
    return this.getOrderById(orderId);
  }

  async getOrderById(orderId) {
    const orderResult = await this.pool.query(
      "SELECT * FROM orders WHERE id = $1",
      [orderId],
    );
    const order = orderResult.rows[0] || null;
    if (!order) return null;
    const linesResult = await this.pool.query(
      "SELECT * FROM order_lines WHERE order_id = $1 ORDER BY id",
      [orderId],
    );
    order.lines = linesResult.rows.map((r) => ({
      itemId: r.item_id,
      quantity: r.quantity,
      received_quantity: r.received_quantity != null ? r.received_quantity : 0,
      received_at: r.received_at || null,
      job_name: r.job_name != null ? String(r.job_name) : "",
    }));
    return order;
  }

  async getOrders(limit = 100) {
    const result = await this.pool.query(
      "SELECT * FROM orders ORDER BY placed_at DESC LIMIT $1",
      [limit],
    );
    const orders = [];
    for (const row of result.rows) {
      const order = await this.getOrderById(row.id);
      if (order) orders.push(order);
    }
    return orders;
  }

  async updateOrderStatus(orderId, status) {
    if (status !== "open" && status !== "received") return { success: false, error: "Invalid status" };
    const result = await this.pool.query(
      "UPDATE orders SET status = $1 WHERE id = $2",
      [status, orderId],
    );
    if (result.rowCount === 0) return { success: false, error: "Order not found" };
    return { success: true, order: await this.getOrderById(orderId) };
  }

  async updateOrder(orderId, poNumber, leadTimeDays, lines, placedAt = null) {
    const id = typeof orderId === "string" ? parseInt(orderId, 10) : Number(orderId);
    if (!Number.isInteger(id) || id < 1) return { success: false, error: "Invalid order ID" };
    const order = await this.getOrderById(id);
    if (!order) return { success: false, error: "Order not found" };
    if (order.status !== "open") return { success: false, error: "Only open orders can be updated" };
    let placed = null;
    if (placedAt) {
      if (typeof placedAt === "string" && /^\d{4}-\d{2}-\d{2}$/.test(placedAt.trim())) {
        placed = placedAt.trim();
      } else if (!Number.isNaN(new Date(placedAt).getTime())) {
        const d = new Date(placedAt);
        placed = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
      }
    }
    const updateResult = placed
      ? await this.pool.query(
          "UPDATE orders SET po_number = $1, lead_time_days = $2, placed_at = $3 WHERE id = $4",
          [String(poNumber).trim(), Math.max(0, parseInt(leadTimeDays, 10) || 5), placed, id],
        )
      : await this.pool.query(
          "UPDATE orders SET po_number = $1, lead_time_days = $2 WHERE id = $3",
          [String(poNumber).trim(), Math.max(0, parseInt(leadTimeDays, 10) || 5), id],
        );
    if (updateResult.rowCount === 0) return { success: false, error: "Order not found" };

    const normalizeIncoming = (rawLines) => {
      const out = [];
      for (const line of rawLines || []) {
        const itemId = String(line.itemId || line.item_id || "").trim();
        const qty = Math.max(0, parseStoredGallons(line.quantity) || 0);
        if (!itemId || qty <= 0) continue;
        const jobName =
          line.job_name != null
            ? String(line.job_name).trim()
            : line.jobName != null
              ? String(line.jobName).trim()
              : "";
        out.push({ itemId, quantity: qty, jobName });
      }
      return out.sort((a, b) =>
        a.itemId === b.itemId
          ? a.jobName.localeCompare(b.jobName)
          : a.itemId.localeCompare(b.itemId),
      );
    };

    const incoming = normalizeIncoming(lines);
    const existingNorm = (order.lines || [])
      .map((l) => ({
        itemId: String(l.itemId || l.item_id || "").trim(),
        quantity: Math.max(0, parseStoredGallons(l.quantity) || 0),
        jobName:
          l.job_name != null
            ? String(l.job_name).trim()
            : l.jobName != null
              ? String(l.jobName).trim()
              : "",
      }))
      .filter((l) => l.itemId && l.quantity > 0)
      .sort((a, b) =>
        a.itemId === b.itemId
          ? a.jobName.localeCompare(b.jobName)
          : a.itemId.localeCompare(b.itemId),
      );

    const linesUnchanged =
      incoming.length === existingNorm.length &&
      incoming.every(
        (l, i) =>
          l.itemId === existingNorm[i].itemId &&
          l.quantity === existingNorm[i].quantity &&
          l.jobName === existingNorm[i].jobName,
      );

    // Header-only edits (e.g. adding a PO number) must not touch lines —
    // rewriting lines was clearing received_quantity / received_at.
    if (linesUnchanged) {
      return { success: true, order: await this.getOrderById(id) };
    }

    // Preserve receive progress for items that stay on the order.
    const receivedMap = {};
    for (const l of order.lines || []) {
      const itemId = String(l.itemId || l.item_id || "").trim();
      if (!itemId) continue;
      receivedMap[itemId] = {
        received_quantity: parseStoredGallons(l.received_quantity ?? l.receivedQuantity) || 0,
        received_at: l.received_at || l.receivedAt || null,
      };
    }

    await this.pool.query("DELETE FROM order_lines WHERE order_id = $1", [id]);
    for (const line of incoming) {
      const prev = receivedMap[line.itemId] || {};
      const prevReceived = Math.max(0, parseStoredGallons(prev.received_quantity) || 0);
      // Cap received at the new ordered qty if quantity was reduced.
      const receivedQty = Math.min(prevReceived, line.quantity);
      const receivedAt = receivedQty > 0 ? prev.received_at || null : null;
      await this.pool.query(
        `INSERT INTO order_lines
           (order_id, item_id, quantity, job_name, received_quantity, received_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [id, line.itemId, line.quantity, line.jobName, receivedQty, receivedAt],
      );
      if (line.jobName) {
        await this.upsertItemJobHistory(line.itemId, line.jobName);
      }
    }
    return { success: true, order: await this.getOrderById(id) };
  }

  async deleteOrder(orderId) {
    const id =
      typeof orderId === "string" ? parseInt(orderId, 10) : Number(orderId);
    if (!Number.isInteger(id) || id < 1)
      return { success: false, error: "Invalid order ID" };
    const result = await this.pool.query("DELETE FROM orders WHERE id = $1", [
      id,
    ]);
    if (result.rowCount === 0) return { success: false, error: "Order not found" };
    return { success: true };
  }

  async getOnOrderSummary() {
    const jobHistory = await this.getItemJobHistoryMap();
    const result = await this.pool.query(
      `SELECT ol.item_id, ol.quantity, ol.received_quantity, ol.job_name, o.placed_at, o.lead_time_days, o.po_number
       FROM order_lines ol
       JOIN orders o ON o.id = ol.order_id
       WHERE o.status = 'open'
       ORDER BY o.placed_at ASC`,
    );
    const byItem = {};
    for (const row of result.rows) {
      const id = row.item_id;
      const ordered = parseStoredGallons(row.quantity) || 0;
      const received = parseStoredGallons(row.received_quantity) || 0;
      const remaining = Math.max(0, ordered - received);
      if (remaining <= 0) continue;
      const placed = new Date(row.placed_at);
      const days = parseInt(row.lead_time_days, 10) || 5;
      const expected = new Date(placed);
      expected.setDate(expected.getDate() + days);
      const po =
        row.po_number != null && String(row.po_number).trim() !== ""
          ? String(row.po_number).trim()
          : null;
      const orderIsLate = (() => {
        const s =
          row.placed_at != null ? String(row.placed_at).trim().slice(0, 10) : "";
        if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
        const [y, m, d] = s.split("-").map(Number);
        const placedUtc = Date.UTC(y, m - 1, d);
        const lead = Math.max(0, parseInt(row.lead_time_days, 10) || 7);
        const expectedUtc = new Date(placedUtc);
        expectedUtc.setUTCDate(expectedUtc.getUTCDate() + lead);
        const dayAfterExpectedUtc = Date.UTC(
          expectedUtc.getUTCFullYear(),
          expectedUtc.getUTCMonth(),
          expectedUtc.getUTCDate() + 1,
        );
        const now = new Date();
        const todayUtcDay = Date.UTC(
          now.getUTCFullYear(),
          now.getUTCMonth(),
          now.getUTCDate(),
        );
        return todayUtcDay >= dayAfterExpectedUtc;
      })();
      const lineIsBackOrdered = received > 0 && remaining > 0;
      if (!byItem[id]) {
        byItem[id] = {
          quantity: 0,
          expectedDate: expected.toISOString(),
          poNumber: po,
          late: false,
          backOrdered: false,
          jobs: [],
        };
      }
      byItem[id].quantity += remaining;
      if (orderIsLate) byItem[id].late = true;
      if (lineIsBackOrdered) byItem[id].backOrdered = true;
      const job = row.job_name != null ? String(row.job_name).trim() : "";
      if (job) {
        const arr = byItem[id].jobs;
        if (Array.isArray(arr) && !arr.includes(job)) arr.push(job);
      }
      if (expected > new Date(byItem[id].expectedDate)) {
        byItem[id].expectedDate = expected.toISOString();
        byItem[id].poNumber = po;
      }
    }
    // Stable display: jobs sorted (numeric-ish strings sort OK lexicographically for same length).
    for (const k of Object.keys(byItem)) {
      if (Array.isArray(byItem[k].jobs)) {
        byItem[k].jobs.sort((a, b) => String(a).localeCompare(String(b)));
      } else {
        byItem[k].jobs = [];
      }
    }

    // Merge persisted job history so Jobs column shows even without open POs.
    for (const itemId of Object.keys(jobHistory || {})) {
      const jobs = Array.isArray(jobHistory[itemId]) ? jobHistory[itemId] : [];
      if (!byItem[itemId]) {
        byItem[itemId] = {
          quantity: 0,
          expectedDate: null,
          poNumber: null,
          late: false,
          backOrdered: false,
          jobs: [...jobs].sort((a, b) => String(a).localeCompare(String(b))),
        };
      } else {
        const arr = Array.isArray(byItem[itemId].jobs) ? byItem[itemId].jobs : [];
        for (const j of jobs) {
          if (j && !arr.includes(j)) arr.push(j);
        }
        arr.sort((a, b) => String(a).localeCompare(String(b)));
        byItem[itemId].jobs = arr;
      }
    }
    return byItem;
  }

  async receiveOrderLine(orderId, itemId, quantity, userName) {
    const order = await this.getOrderById(orderId);
    if (!order) return { success: false, error: "Order not found" };
    if (order.status !== "open") return { success: false, error: "Order is not open for receiving" };
    const line = (order.lines || []).find((l) => String(l.itemId) === String(itemId));
    if (!line) return { success: false, error: "Item not on this order" };
    const ordered = parseStoredGallons(line.quantity) || 0;
    const alreadyReceived = parseStoredGallons(line.received_quantity) || 0;
    const receiveQty = Math.max(
      0,
      Math.min(parseStoredGallons(quantity), ordered - alreadyReceived),
    );
    if (receiveQty <= 0) return { success: false, error: "No quantity remaining to receive for this line" };
    const now = new Date().toISOString();
    const newReceived = alreadyReceived + receiveQty;
    await this.pool.query(
      `UPDATE order_lines SET received_quantity = $1, received_at = $2 WHERE order_id = $3 AND item_id = $4`,
      [newReceived, now, orderId, String(itemId).trim()],
    );
    const updatedOrder = await this.getOrderById(orderId);
    const allReceived = (updatedOrder.lines || []).every(
      (l) => (parseStoredGallons(l.received_quantity) || 0) >= (parseStoredGallons(l.quantity) || 0),
    );
    if (allReceived) {
      await this.pool.query("UPDATE orders SET status = $1 WHERE id = $2", ["received", orderId]);
      updatedOrder.status = "received";
    }
    await this.applyLotDateFromOrderIfNeeded(itemId, order);
    return { success: true, receivedQuantity: receiveQty, order: await this.getOrderById(orderId) };
  }

  async getBackOrderCount() {
    const result = await this.pool.query(
      `SELECT COUNT(*) AS count FROM (
         SELECT o.id
         FROM orders o
         JOIN order_lines ol ON ol.order_id = o.id
         WHERE o.status = 'open'
         GROUP BY o.id
         HAVING SUM(COALESCE(ol.received_quantity, 0)) > 0
            AND SUM(ol.quantity - COALESCE(ol.received_quantity, 0)) > 0
       ) t`,
    );
    return result.rows[0] ? parseInt(result.rows[0].count, 10) : 0;
  }

  /**
   * Same UTC-based "late" rule as client isLateOrder: late when today (UTC)
   * is on or after the day after expected (UTC). Keeps home badge and deliveries tab in sync.
   */
  static isOrderLate(order) {
    if (!order || order.status !== "open") return false;
    const placedAt = order.placed_at;
    if (!placedAt) return false;
    const s = typeof placedAt === "string" ? placedAt.trim().slice(0, 10) : "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const [y, m, d] = s.split("-").map(Number);
    const placedUtc = Date.UTC(y, m - 1, d);
    const days = Math.max(0, parseInt(order.lead_time_days, 10) || 7);
    const expectedUtc = new Date(placedUtc);
    expectedUtc.setUTCDate(expectedUtc.getUTCDate() + days);
    const dayAfterExpectedUtc = Date.UTC(
      expectedUtc.getUTCFullYear(),
      expectedUtc.getUTCMonth(),
      expectedUtc.getUTCDate() + 1,
    );
    const now = new Date();
    const todayUtcDay = Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
    );
    return todayUtcDay >= dayAfterExpectedUtc;
  }

  async getLateOrderCount() {
    const result = await this.pool.query(
      "SELECT id, placed_at, lead_time_days, status FROM orders WHERE status = 'open'",
    );
    let count = 0;
    for (const row of result.rows) {
      const order = {
        status: row.status,
        placed_at: row.placed_at,
        lead_time_days: row.lead_time_days,
      };
      if (Database.isOrderLate(order)) count += 1;
    }
    return count;
  }

  async updateOrderReceivedLines(orderId, lines) {
    const id = typeof orderId === "string" ? parseInt(orderId, 10) : Number(orderId);
    if (!Number.isInteger(id) || id < 1) return { success: false, error: "Invalid order ID" };
    const order = await this.getOrderById(id);
    if (!order) return { success: false, error: "Order not found" };
    if (order.status !== "received") return { success: false, error: "Only completed (received) orders can have received quantities adjusted" };
    for (const entry of lines || []) {
      const itemId = (entry.itemId != null ? entry.itemId : entry.item_id) != null ? String(entry.itemId != null ? entry.itemId : entry.item_id).trim() : null;
      const receivedQty = Math.max(0, parseStoredGallons(entry.received_quantity) || 0);
      if (!itemId) continue;
      const line = (order.lines || []).find((l) => String(l.itemId) === String(itemId));
      if (!line) continue;
      const ordered = parseStoredGallons(line.quantity) || 0;
      const newReceived = Math.min(receivedQty, ordered);
      const newReceivedAt = newReceived > 0 ? (line.received_at || new Date().toISOString()) : null;
      await this.pool.query(
        "UPDATE order_lines SET received_quantity = $1, received_at = $2 WHERE order_id = $3 AND item_id = $4",
        [newReceived, newReceivedAt, id, itemId],
      );
    }
    const updated = await this.getOrderById(id);
    const anyRemaining = (updated.lines || []).some(
      (l) => (parseStoredGallons(l.received_quantity) || 0) < (parseStoredGallons(l.quantity) || 0),
    );
    if (anyRemaining) {
      await this.pool.query("UPDATE orders SET status = $1 WHERE id = $2", ["open", id]);
      updated.status = "open";
    }
    return { success: true, order: await this.getOrderById(id) };
  }

  async addWasteTracking(entry) {
    const toNum = (v) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? n : 0;
    };
    const paintIn = toNum(entry.paint_inches);
    const clearIn = toNum(entry.clear_toner_inches);
    const primerIn = toNum(entry.primer_inches);
    const acetoneIn = toNum(entry.acetone_inches);
    const GALLONS_PER_INCH = 0.37;
    const toGal = (inches) => Math.round(inches * GALLONS_PER_INCH * 100) / 100;
    const paintGal = entry.paint_gallons != null ? toNum(entry.paint_gallons) : toGal(paintIn);
    const clearGal =
      entry.clear_toner_gallons != null
        ? toNum(entry.clear_toner_gallons)
        : toGal(clearIn);
    const primerGal =
      entry.primer_gallons != null ? toNum(entry.primer_gallons) : toGal(primerIn);
    const acetoneGal =
      entry.acetone_gallons != null
        ? toNum(entry.acetone_gallons)
        : toGal(acetoneIn);

    const result = await this.pool.query(
      `INSERT INTO waste_tracking (
         entry_date, user_name,
         paint_inches, clear_toner_inches, primer_inches, acetone_inches,
         paint_gallons, clear_toner_gallons, primer_gallons, acetone_gallons
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING *`,
      [
        labeledWasteEntryDate(entry.entry_date),
        entry.user_name != null ? String(entry.user_name).trim() : "",
        paintIn,
        clearIn,
        primerIn,
        acetoneIn,
        paintGal,
        clearGal,
        primerGal,
        acetoneGal,
      ],
    );
    return { success: true, entry: result.rows[0] };
  }

  async getWasteTracking(limit = 100) {
    const lim = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 2000);
    const result = await this.pool.query(
      `SELECT * FROM waste_tracking
       ORDER BY entry_date DESC, created_at DESC
       LIMIT $1`,
      [lim],
    );
    return result.rows;
  }

  async deleteWasteTracking(id) {
    const entryId = typeof id === "string" ? parseInt(id, 10) : Number(id);
    if (!Number.isInteger(entryId) || entryId < 1) {
      return { success: false, error: "Invalid entry ID" };
    }
    const result = await this.pool.query(
      `DELETE FROM waste_tracking WHERE id = $1`,
      [entryId],
    );
    if (result.rowCount === 0) {
      return { success: false, error: "Entry not found" };
    }
    return { success: true, deleted: result.rowCount };
  }

  async updateWasteTracking(id, entry) {
    const entryId = typeof id === "string" ? parseInt(id, 10) : Number(id);
    if (!Number.isInteger(entryId) || entryId < 1) {
      return { success: false, error: "Invalid entry ID" };
    }
    const toNum = (v) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? n : 0;
    };
    const paintIn = toNum(entry.paint_inches);
    const clearIn = toNum(entry.clear_toner_inches);
    const primerIn = toNum(entry.primer_inches);
    const acetoneIn = toNum(entry.acetone_inches);
    const GALLONS_PER_INCH = 0.37;
    const toGal = (inches) => Math.round(inches * GALLONS_PER_INCH * 100) / 100;
    const paintGal =
      entry.paint_gallons != null ? toNum(entry.paint_gallons) : toGal(paintIn);
    const clearGal =
      entry.clear_toner_gallons != null
        ? toNum(entry.clear_toner_gallons)
        : toGal(clearIn);
    const primerGal =
      entry.primer_gallons != null
        ? toNum(entry.primer_gallons)
        : toGal(primerIn);
    const acetoneGal =
      entry.acetone_gallons != null
        ? toNum(entry.acetone_gallons)
        : toGal(acetoneIn);

    const result = await this.pool.query(
      `UPDATE waste_tracking SET
         entry_date = $1,
         user_name = $2,
         paint_inches = $3,
         clear_toner_inches = $4,
         primer_inches = $5,
         acetone_inches = $6,
         paint_gallons = $7,
         clear_toner_gallons = $8,
         primer_gallons = $9,
         acetone_gallons = $10
       WHERE id = $11
       RETURNING *`,
      [
        labeledWasteEntryDate(entry.entry_date),
        entry.user_name != null ? String(entry.user_name).trim() : "",
        paintIn,
        clearIn,
        primerIn,
        acetoneIn,
        paintGal,
        clearGal,
        primerGal,
        acetoneGal,
        entryId,
      ],
    );
    if (result.rowCount === 0) {
      return { success: false, error: "Entry not found" };
    }
    return { success: true, entry: result.rows[0] };
  }

  async getWasteTrackingUnreadCount() {
    const result = await this.pool.query(
      `SELECT COUNT(*)::int AS c
       FROM waste_tracking
       WHERE admin_seen_at IS NULL`,
    );
    return result.rows[0]?.c || 0;
  }

  async markWasteTrackingSeen() {
    const result = await this.pool.query(
      `UPDATE waste_tracking
       SET admin_seen_at = NOW()
       WHERE admin_seen_at IS NULL
       RETURNING id`,
    );
    return { success: true, updated: result.rowCount || 0 };
  }

  // --- Lineup (line load estimates for mixers) ---

  static LINEUP_PIECE_TYPES = ["cabs", "door/drawers", "molding"];

  _normalizeLineupPieceTypes(raw) {
    const allowed = new Set(Database.LINEUP_PIECE_TYPES);
    const parts = String(raw || "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter((s) => allowed.has(s));
    return [...new Set(parts)];
  }

  _formatLineupPieceTypes(types) {
    return types.join(",");
  }

  async getLineup(limit = 100, viewerUserName = "") {
    const lim = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 500);
    const viewer = String(viewerUserName || "").trim().toLowerCase();
    const result = await this.pool.query(
      `SELECT l.*,
              CASE WHEN m.lineup_id IS NOT NULL THEN true ELSE false END AS mixed_by_me
       FROM lineup l
       LEFT JOIN lineup_mixed m
         ON m.lineup_id = l.id
        AND lower(trim(m.user_name)) = $2
       ORDER BY l.created_at DESC, l.id DESC
       LIMIT $1`,
      [lim, viewer || ""],
    );
    return result.rows;
  }

  async getLatestLineup() {
    const result = await this.pool.query(
      `SELECT * FROM lineup
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
    );
    return result.rows[0] || null;
  }

  async setLineupMixed(id, userName, mixed) {
    const entryId = typeof id === "string" ? parseInt(id, 10) : Number(id);
    if (!Number.isInteger(entryId) || entryId < 1) {
      return { success: false, error: "Invalid entry ID" };
    }
    const requester = String(userName || "").trim();
    if (!requester) {
      return { success: false, error: "User name is required" };
    }
    const exists = await this.pool.query(
      `SELECT id FROM lineup WHERE id = $1 LIMIT 1`,
      [entryId],
    );
    if (!exists.rows[0]) {
      return { success: false, error: "Entry not found" };
    }
    if (mixed === false || mixed === "false" || mixed === 0) {
      await this.pool.query(
        `DELETE FROM lineup_mixed
         WHERE lineup_id = $1 AND lower(trim(user_name)) = lower(trim($2))`,
        [entryId, requester],
      );
      return { success: true, mixed: false };
    }
    await this.pool.query(
      `INSERT INTO lineup_mixed (lineup_id, user_name, mixed_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (lineup_id, user_name)
       DO UPDATE SET mixed_at = NOW()`,
      [entryId, requester],
    );
    return { success: true, mixed: true };
  }

  async addLineup(entry) {
    const jobName =
      entry.job_name != null ? String(entry.job_name).trim() : "";
    const colorName =
      entry.color_name != null ? String(entry.color_name).trim() : "";
    const materialType =
      entry.material_type != null
        ? String(entry.material_type).trim().toLowerCase()
        : "";
    const itemId =
      entry.item_id != null && String(entry.item_id).trim() !== ""
        ? String(entry.item_id).trim()
        : null;
    const pieceTypes = this._normalizeLineupPieceTypes(entry.item_type);
    const itemType = this._formatLineupPieceTypes(pieceTypes);
    const cartNumber =
      entry.cart_number != null ? String(entry.cart_number).trim() : "";
    const userName =
      entry.user_name != null ? String(entry.user_name).trim() : "";
    const carsQty = Number(entry.cars_qty);
    let laps = parseInt(entry.laps, 10);
    if (laps !== 2) laps = 1;
    if (/^rework$/i.test(jobName)) laps = 1;
    if (!jobName) return { success: false, error: "Job number is required" };
    if (!colorName) return { success: false, error: "Color is required" };
    if (!itemType) {
      return {
        success: false,
        error: "Select at least one item type (cabs, door/drawers, molding)",
      };
    }
    if (!Number.isFinite(carsQty) || carsQty <= 0) {
      return { success: false, error: "Cars qty must be greater than zero" };
    }
    if (!cartNumber) {
      return { success: false, error: "Starting cart number is required" };
    }
    if (!userName) return { success: false, error: "User name is required" };

    const result = await this.pool.query(
      `INSERT INTO lineup (
         job_name, color_name, material_type, item_id, item_type,
         cars_qty, laps, cart_number, user_name
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING *`,
      [
        jobName,
        colorName,
        materialType,
        itemId,
        itemType,
        carsQty,
        laps,
        cartNumber,
        userName,
      ],
    );
    return { success: true, entry: result.rows[0] };
  }

  async updateLineup(id, entry, requestingUser) {
    const entryId = typeof id === "string" ? parseInt(id, 10) : Number(id);
    if (!Number.isInteger(entryId) || entryId < 1) {
      return { success: false, error: "Invalid entry ID" };
    }
    const existing = await this.pool.query(
      `SELECT * FROM lineup WHERE id = $1 LIMIT 1`,
      [entryId],
    );
    const row = existing.rows[0];
    if (!row) return { success: false, error: "Entry not found" };
    const requester = String(requestingUser || "").trim().toLowerCase();
    const owner = String(row.user_name || "").trim().toLowerCase();
    const isAdmin =
      requester === "admin123" || requester === "admin";
    if (!requester || (requester !== owner && !isAdmin)) {
      return {
        success: false,
        error: "Only the person who added this lineup can edit it",
      };
    }

    const jobName =
      entry.job_name != null
        ? String(entry.job_name).trim()
        : row.job_name;
    const colorName =
      entry.color_name != null
        ? String(entry.color_name).trim()
        : row.color_name;
    const materialType =
      entry.material_type != null
        ? String(entry.material_type).trim().toLowerCase()
        : row.material_type || "";
    const itemId =
      entry.item_id !== undefined
        ? entry.item_id != null && String(entry.item_id).trim() !== ""
          ? String(entry.item_id).trim()
          : null
        : row.item_id;
    const pieceTypes =
      entry.item_type != null
        ? this._normalizeLineupPieceTypes(entry.item_type)
        : this._normalizeLineupPieceTypes(row.item_type);
    const itemType = this._formatLineupPieceTypes(pieceTypes);
    const cartNumber =
      entry.cart_number != null
        ? String(entry.cart_number).trim()
        : row.cart_number;
    const carsQty =
      entry.cars_qty != null ? Number(entry.cars_qty) : Number(row.cars_qty);
    let laps =
      entry.laps != null ? parseInt(entry.laps, 10) : parseInt(row.laps, 10);
    if (laps !== 2) laps = 1;
    if (/^rework$/i.test(jobName)) laps = 1;
    if (!jobName) return { success: false, error: "Job number is required" };
    if (!colorName) return { success: false, error: "Color is required" };
    if (!itemType) {
      return {
        success: false,
        error: "Select at least one item type (cabs, door/drawers, molding)",
      };
    }
    if (!Number.isFinite(carsQty) || carsQty <= 0) {
      return { success: false, error: "Cars qty must be greater than zero" };
    }
    if (!cartNumber) {
      return { success: false, error: "Starting cart number is required" };
    }

    const result = await this.pool.query(
      `UPDATE lineup SET
         job_name = $2,
         color_name = $3,
         material_type = $4,
         item_id = $5,
         item_type = $6,
         cars_qty = $7,
         laps = $8,
         cart_number = $9,
         updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [
        entryId,
        jobName,
        colorName,
        materialType,
        itemId,
        itemType,
        carsQty,
        laps,
        cartNumber,
      ],
    );
    if (result.rowCount === 0) {
      return { success: false, error: "Entry not found" };
    }
    return { success: true, entry: result.rows[0] };
  }

  async deleteLineup(id, requestingUser) {
    const entryId = typeof id === "string" ? parseInt(id, 10) : Number(id);
    if (!Number.isInteger(entryId) || entryId < 1) {
      return { success: false, error: "Invalid entry ID" };
    }
    const existing = await this.pool.query(
      `SELECT id, user_name FROM lineup WHERE id = $1 LIMIT 1`,
      [entryId],
    );
    const row = existing.rows[0];
    if (!row) return { success: false, error: "Entry not found" };
    const requester = String(requestingUser || "").trim().toLowerCase();
    const owner = String(row.user_name || "").trim().toLowerCase();
    const isAdmin =
      requester === "admin123" || requester === "admin";
    if (!requester || (requester !== owner && !isAdmin)) {
      return {
        success: false,
        error: "Only the person who added this lineup can delete it",
      };
    }
    const result = await this.pool.query(
      `DELETE FROM lineup WHERE id = $1`,
      [entryId],
    );
    if (result.rowCount === 0) {
      return { success: false, error: "Entry not found" };
    }
    return { success: true, deleted: result.rowCount };
  }

  async hasProcessedTransaction(transactionId) {
    const id = transactionId != null ? String(transactionId).trim() : "";
    if (!id) return false;
    const result = await this.pool.query(
      `SELECT 1 FROM processed_transactions WHERE transaction_id = $1 LIMIT 1`,
      [id],
    );
    return result.rows.length > 0;
  }

  async addMaterialUsage(entry) {
    const qtyGallons = Number(entry.qty_gallons) || 0;
    let catalystOz;
    if (entry.catalyst_oz != null && !isNaN(Number(entry.catalyst_oz))) {
      catalystOz = Number(entry.catalyst_oz);
    } else {
      const t = String(entry.material_type || "").toLowerCase();
      const pct =
        t === "paint" || t === "custom_paint" ? 3.9 : 4;
      catalystOz = Math.round(qtyGallons * (pct / 100) * 128 * 10) / 10;
    }
    const catalystGallons = catalystOz / 128;
    const materialType = entry.material_type != null ? String(entry.material_type).trim() : null;
    const cupGun = entry.cup_gun === true;
    const result = await this.pool.query(
      `INSERT INTO material_usage (entry_date, entry_time, job_name, item_id, color_name, qty_gallons, catalyst_gallons, catalyst_oz, catalyzed_confirmed, booth, user_name, material_type, cup_gun)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING *`,
      [
        entry.entry_date || null,
        entry.entry_time || null,
        entry.job_name != null ? String(entry.job_name).trim() : "",
        entry.item_id != null ? String(entry.item_id).trim() : "",
        entry.color_name != null ? String(entry.color_name).trim() : "",
        qtyGallons,
        catalystGallons,
        catalystOz,
        entry.catalyzed_confirmed === true,
        entry.booth != null ? String(entry.booth).trim() : "",
        entry.user_name != null ? String(entry.user_name).trim() : "",
        materialType || null,
        cupGun,
      ],
    );
    const row = result.rows[0];
    return {
      success: true,
      id: row.id,
      created_at: row.created_at,
      entry: row,
    };
  }

  async getMaterialUsage(boothFilter = null, limit = 500, fromDate = null, toDate = null, excludeAdmin = false, options = {}) {
    const conditions = [];
    const params = [];
    let paramIndex = 1;
    if (excludeAdmin) {
      conditions.push(`(user_name IS NULL OR LOWER(TRIM(user_name)) NOT IN ('admin123', 'admin'))`);
    }
    if (boothFilter && boothFilter.trim() !== "" && boothFilter.toLowerCase() !== "all") {
      conditions.push(`booth = $${paramIndex}`);
      params.push(boothFilter.trim());
      paramIndex++;
    }
    if (fromDate && String(fromDate).trim() !== "") {
      conditions.push(`entry_date >= $${paramIndex}`);
      params.push(String(fromDate).trim());
      paramIndex++;
    }
    if (toDate && String(toDate).trim() !== "") {
      conditions.push(`entry_date <= $${paramIndex}`);
      params.push(String(toDate).trim());
      paramIndex++;
    }
    const itemId =
      options?.itemId != null && String(options.itemId).trim() !== ""
        ? String(options.itemId).trim()
        : null;
    const colorName =
      options?.colorName != null && String(options.colorName).trim() !== ""
        ? String(options.colorName).trim()
        : null;
    if (itemId || colorName) {
      const ors = [];
      if (itemId) {
        ors.push(`item_id = $${paramIndex}`);
        params.push(itemId);
        paramIndex++;
      }
      if (colorName) {
        ors.push(`LOWER(TRIM(color_name)) = LOWER($${paramIndex})`);
        params.push(colorName);
        paramIndex++;
      }
      conditions.push(`(${ors.join(" OR ")})`);
    }
    const whereClause =
      conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    params.push(limit);
    const query = `SELECT * FROM material_usage ${whereClause} ORDER BY created_at DESC LIMIT $${paramIndex}`;
    const result = await this.pool.query(query, params);
    return result.rows;
  }

  /**
   * Distinct months/years that have material-usage qty (excludes admin users).
   * entry_date is TEXT (YYYY-MM-DD) — use substring, not ::date, so bad rows
   * cannot wipe the whole result set.
   */
  async getMaterialUsageExportPeriods() {
    const excludeAdmin = `(user_name IS NULL OR LOWER(TRIM(COALESCE(user_name, ''))) NOT IN ('admin123', 'admin'))`;
    const monthsResult = await this.pool.query(
      `SELECT
         LEFT(TRIM(entry_date), 7) AS period_key,
         COUNT(*)::int AS entry_count,
         COALESCE(SUM(qty_gallons), 0)::float AS total_gal
       FROM material_usage
       WHERE entry_date IS NOT NULL
         AND TRIM(entry_date) <> ''
         AND LEFT(TRIM(entry_date), 7) ~ '^\\d{4}-\\d{2}$'
         AND ${excludeAdmin}
       GROUP BY 1
       HAVING COALESCE(SUM(qty_gallons), 0) > 0 OR COUNT(*) > 0
       ORDER BY 1 DESC`,
    );
    const yearsResult = await this.pool.query(
      `SELECT
         LEFT(TRIM(entry_date), 4) AS period_key,
         COUNT(*)::int AS entry_count,
         COALESCE(SUM(qty_gallons), 0)::float AS total_gal
       FROM material_usage
       WHERE entry_date IS NOT NULL
         AND TRIM(entry_date) <> ''
         AND LEFT(TRIM(entry_date), 4) ~ '^\\d{4}$'
         AND ${excludeAdmin}
       GROUP BY 1
       HAVING COALESCE(SUM(qty_gallons), 0) > 0 OR COUNT(*) > 0
       ORDER BY 1 DESC`,
    );
    return {
      months: monthsResult.rows.map((r) => ({
        key: String(r.period_key),
        entryCount: Number(r.entry_count) || 0,
        totalGal: Math.round((Number(r.total_gal) || 0) * 100) / 100,
      })),
      years: yearsResult.rows.map((r) => ({
        key: String(r.period_key),
        entryCount: Number(r.entry_count) || 0,
        totalGal: Math.round((Number(r.total_gal) || 0) * 100) / 100,
      })),
    };
  }

  async updateMaterialUsageCatalyzed(id, confirmed) {
    const confirmedAt = confirmed ? new Date().toISOString() : null;
    const result = await this.pool.query(
      `UPDATE material_usage SET catalyzed_confirmed = $1, catalyzed_confirmed_at = $2 WHERE id = $3`,
      [Boolean(confirmed), confirmedAt, id],
    );
    if (result.rowCount === 0) return { success: false, error: "Not found" };
    return { success: true };
  }

  async updateMaterialUsage(id, entry, auth = {}) {
    const entryId = typeof id === "string" ? parseInt(id, 10) : Number(id);
    if (!Number.isInteger(entryId) || entryId < 1) {
      return { success: false, error: "Invalid entry ID" };
    }
    const existing = await this.pool.query(
      `SELECT * FROM material_usage WHERE id = $1 LIMIT 1`,
      [entryId],
    );
    const prev = existing.rows[0];
    if (!prev) return { success: false, error: "Not found" };

    const requesterIsAdmin = auth.isAdmin === true;
    const requestingUser = String(auth.requestingUser || "")
      .trim()
      .toLowerCase();
    if (!requesterIsAdmin) {
      const owner = String(prev.user_name || "")
        .trim()
        .toLowerCase();
      if (
        !requestingUser ||
        requestingUser === "unknown" ||
        owner !== requestingUser
      ) {
        return {
          success: false,
          error: "You can only edit your own material usage entries",
          status: 403,
        };
      }
      // Non-admins cannot reassign the entry to another user
      entry.user_name = prev.user_name;
    }

    const qtyGallons = Number(entry.qty_gallons) || 0;
    const catalystOz =
      entry.catalyst_oz != null && !isNaN(Number(entry.catalyst_oz))
        ? Number(entry.catalyst_oz)
        : (() => {
            const t = String(entry.material_type || "").toLowerCase();
            const pct =
              t === "paint" || t === "custom_paint" ? 3.9 : 4;
            return Math.round(qtyGallons * (pct / 100) * 128 * 10) / 10;
          })();
    const catalystGallons = catalystOz / 128;
    const materialType =
      entry.material_type != null ? String(entry.material_type).trim() : null;
    const cupGun = entry.cup_gun === true;
    const result = await this.pool.query(
      `UPDATE material_usage SET
         entry_date = $1,
         entry_time = $2,
         job_name = $3,
         item_id = $4,
         color_name = $5,
         qty_gallons = $6,
         catalyst_gallons = $7,
         catalyst_oz = $8,
         catalyzed_confirmed = $9,
         booth = $10,
         user_name = $11,
         material_type = $12,
         cup_gun = $13
       WHERE id = $14
       RETURNING *`,
      [
        entry.entry_date || null,
        entry.entry_time || null,
        entry.job_name != null ? String(entry.job_name).trim() : "",
        entry.item_id != null ? String(entry.item_id).trim() : "",
        entry.color_name != null ? String(entry.color_name).trim() : "",
        qtyGallons,
        catalystGallons,
        catalystOz,
        entry.catalyzed_confirmed === true,
        entry.booth != null ? String(entry.booth).trim() : "",
        entry.user_name != null ? String(entry.user_name).trim() : "",
        materialType || null,
        cupGun,
        entryId,
      ],
    );
    if (result.rowCount === 0) return { success: false, error: "Not found" };
    const next = result.rows[0];
    return { success: true, entry: next };
  }

  async deleteMaterialUsage(id) {
    const entryId = typeof id === "string" ? parseInt(id, 10) : Number(id);
    if (!Number.isInteger(entryId) || entryId < 1) {
      return { success: false, error: "Invalid entry ID" };
    }
    const result = await this.pool.query(
      `DELETE FROM material_usage WHERE id = $1`,
      [entryId],
    );
    if (result.rowCount === 0) {
      return { success: false, error: "Entry not found" };
    }
    return { success: true, deleted: result.rowCount };
  }

  /** Custom paint/stain recycle due = lot date + 9 months. */
  static CUSTOM_RECYCLE_MONTHS = 9;

  static recycleDueDateFromLotDate(lotDateStr) {
    const s = lotDateStr != null ? String(lotDateStr).trim() : "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
    const d = new Date(`${s}T12:00:00`);
    if (isNaN(d.getTime())) return null;
    d.setMonth(d.getMonth() + Database.CUSTOM_RECYCLE_MONTHS);
    return d.toISOString().slice(0, 10);
  }

  static lotDateFromOrderPlacedAt(placedAt) {
    if (!placedAt) return null;
    const s = String(placedAt).trim().slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
  }

  /** Actions that reset custom recycle due date (activity date + 9 months). */
  static recycleActivityActions() {
    return ["check_out", "receiving", "recycled"];
  }

  static recycleDueDateFromActivityIso(isoTimestamp) {
    const d = new Date(isoTimestamp);
    if (isNaN(d.getTime())) return null;
    d.setMonth(d.getMonth() + Database.CUSTOM_RECYCLE_MONTHS);
    return d.toISOString().slice(0, 10);
  }

  async getLastRecycleActivityTimestampForItem(itemId) {
    const id = itemId != null ? String(itemId).trim() : "";
    if (!id) return null;
    const actions = Database.recycleActivityActions();
    const result = await this.pool.query(
      `SELECT timestamp FROM audit_log
       WHERE "itemId" = $1
         AND (
           action = ANY($2::text[])
           OR (
             action = 'update'
             AND details IS NOT NULL
             AND trim(details) <> ''
             AND COALESCE((details::jsonb)->>'_actionType', '') = ANY($2::text[])
           )
         )
       ORDER BY timestamp DESC
       LIMIT 1`,
      [id, actions],
    );
    return result.rows[0]?.timestamp || null;
  }

  /**
   * Set recycle_date from latest check-out/receiving for custom_paint/custom_stain.
   */
  async updateRecycleDateFromLastActivity(itemId) {
    const id = itemId != null ? String(itemId).trim() : "";
    if (!id) return { success: false };
    const item = await this.getItem(id);
    if (!item) return { success: false, error: "Item not found" };
    const t = (item.type || "").toLowerCase();
    if (t !== "custom_paint" && t !== "custom_stain") {
      return { success: true, skipped: true };
    }
    const activityTs = await this.getLastRecycleActivityTimestampForItem(id);
    if (!activityTs) {
      return this.updateRecycleDateFromLotDate(id);
    }
    const recycleDate = Database.recycleDueDateFromActivityIso(activityTs);
    if (!recycleDate) return { success: false, error: "Invalid activity timestamp" };
    await this.updateItem(id, { recycle_date: recycleDate });
    return { success: true, recycle_date: recycleDate, source: "activity" };
  }

  /**
   * Set recycle_date from lot_date for custom_paint/custom_stain.
   */
  async updateRecycleDateFromLotDate(itemId) {
    const id = itemId != null ? String(itemId).trim() : "";
    if (!id) return { success: false };
    const item = await this.getItem(id);
    if (!item) return { success: false, error: "Item not found" };
    const t = (item.type || "").toLowerCase();
    if (t !== "custom_paint" && t !== "custom_stain") {
      return { success: true, skipped: true };
    }
    const lot =
      item.lot_date != null ? String(item.lot_date).trim() : "";
    if (!lot) return { success: true, skipped: true, reason: "no_lot_date" };
    const recycleDate = Database.recycleDueDateFromLotDate(lot);
    if (!recycleDate) return { success: false, error: "Invalid lot date" };
    await this.updateItem(id, { recycle_date: recycleDate });
    return { success: true, recycle_date: recycleDate, lot_date: lot };
  }

  async applyLotDateFromOrderIfNeeded(itemId, order) {
    const id = itemId != null ? String(itemId).trim() : "";
    if (!id || !order) return { success: true, skipped: true };
    const item = await this.getItem(id);
    if (!item) return { success: true, skipped: true };
    const t = (item.type || "").toLowerCase();
    if (t !== "custom_paint" && t !== "custom_stain") {
      return { success: true, skipped: true };
    }
    const existingLot =
      item.lot_date != null ? String(item.lot_date).trim() : "";
    if (existingLot) return { success: true, skipped: true, reason: "has_lot_date" };
    const lotDate = Database.lotDateFromOrderPlacedAt(order.placed_at);
    if (!lotDate) return { success: true, skipped: true, reason: "no_order_date" };
    const recycleDate = Database.recycleDueDateFromLotDate(lotDate);
    await this.updateItem(id, { lot_date: lotDate, recycle_date: recycleDate });
    return { success: true, lot_date: lotDate, recycle_date: recycleDate };
  }

  /** Set quantity to 0 for every custom paint/stain item. */
  async zeroAllCustomQuantities(userName = "admin") {
    return this.zeroCustomQuantities({ userName, staleDays: null });
  }

  /**
   * Zero custom paint/stain quantities.
   * If staleDays is set, only items with no quantity transaction
   * (check-in/out, receiving, recycled, add, or qty update) in that window.
   */
  async zeroCustomQuantities({ userName = "admin", staleDays = null } = {}) {
    const nowIso = new Date().toISOString();
    const qtyActions = [
      "check_in",
      "check_out",
      "receiving",
      "recycled",
      "add",
    ];
    let result;
    if (staleDays != null && Number(staleDays) > 0) {
      const days = Number(staleDays);
      const cutoff = new Date(
        Date.now() - days * 24 * 60 * 60 * 1000,
      ).toISOString();
      result = await this.pool.query(
        `UPDATE items
         SET quantity = 0, "updatedAt" = $1
         WHERE lower(COALESCE(type, '')) IN ('custom_paint', 'custom_stain')
           AND COALESCE(quantity, 0) <> 0
           AND NOT EXISTS (
             SELECT 1 FROM audit_log a
             WHERE a."itemId" = items.id
               AND a.timestamp >= $2
               AND (
                 a.action = ANY($3::text[])
                 OR (
                   a.action = 'update'
                   AND a.details IS NOT NULL
                   AND trim(a.details) <> ''
                   AND (
                     (a.details::jsonb) ? 'quantityChange'
                     OR (a.details::jsonb) ? 'newQuantity'
                     OR (a.details::jsonb) ? 'oldQuantity'
                     OR (a.details::jsonb) ? 'quantity'
                   )
                 )
               )
           )
         RETURNING id, name, quantity`,
        [nowIso, cutoff, qtyActions],
      );
    } else {
      result = await this.pool.query(
        `UPDATE items
         SET quantity = 0, "updatedAt" = $1
         WHERE lower(COALESCE(type, '')) IN ('custom_paint', 'custom_stain')
           AND COALESCE(quantity, 0) <> 0
         RETURNING id, name, quantity`,
        [nowIso],
      );
    }
    const updated = result.rows || [];
    if (updated.length > 0) {
      try {
        await this.pool.query(
          `INSERT INTO audit_log (action, "itemId", "userName", details, timestamp)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            staleDays != null
              ? "zero_stale_custom_quantities"
              : "zero_custom_quantities",
            null,
            userName || "admin",
            JSON.stringify({
              updatedCount: updated.length,
              itemIds: updated.map((r) => r.id).slice(0, 200),
              ...(staleDays != null ? { staleDays: Number(staleDays) } : {}),
            }),
            nowIso,
          ],
        );
      } catch (e) {
        console.warn("Audit log for zero custom quantities:", e?.message || e);
      }
    }
    return {
      success: true,
      updated: updated.length,
      ...(staleDays != null ? { staleDays: Number(staleDays) } : {}),
    };
  }

  /** Recompute recycle_date: latest check-out/receiving + 9 months, else lot date + 9 months. */
  async syncAllCustomRecycleDatesFromAudit() {
    const result = await this.pool.query(
      `SELECT id, type, lot_date, recycle_date FROM items WHERE lower(type) IN ('custom_paint', 'custom_stain')`,
    );
    let updated = 0;
    let skipped = 0;
    let fromActivity = 0;
    let fromLot = 0;
    for (const row of result.rows) {
      const activityTs = await this.getLastRecycleActivityTimestampForItem(row.id);
      const lot = row.lot_date != null ? String(row.lot_date).trim() : "";
      let expected = null;
      let source = null;
      if (activityTs) {
        expected = Database.recycleDueDateFromActivityIso(activityTs);
        source = "activity";
      } else if (lot) {
        expected = Database.recycleDueDateFromLotDate(lot);
        source = "lot";
      }
      if (!expected) {
        skipped += 1;
        continue;
      }
      const current =
        row.recycle_date != null ? String(row.recycle_date).trim() : "";
      if (current === expected) {
        skipped += 1;
        continue;
      }
      await this.updateItem(row.id, { recycle_date: expected });
      updated += 1;
      if (source === "activity") fromActivity += 1;
      else if (source === "lot") fromLot += 1;
    }
    return { success: true, updated, skipped, fromActivity, fromLot, total: result.rows.length };
  }

  /**
   * Custom paint/stain orders: totals, job breakdown, color breakdown, per week/month.
   */
  async getCustomColorsOrderReport(fromDate, toDate, groupBy = "week") {
    const trunc =
      groupBy === "month"
        ? "month"
        : groupBy === "year"
          ? "year"
          : groupBy === "lifetime"
            ? "lifetime"
            : "week";
    let from =
      fromDate || new Date(Date.now() - 84 * 86400000).toISOString().slice(0, 10);
    const to = toDate || new Date().toISOString().slice(0, 10);
    const CUSTOM_COLORS_EARLIEST = "2026-01-01";
    if (trunc === "year" || trunc === "lifetime") {
      from = CUSTOM_COLORS_EARLIEST;
    } else if (from < CUSTOM_COLORS_EARLIEST) {
      from = CUSTOM_COLORS_EARLIEST;
    }

    const formatBucketLabel = (d) => {
      if (trunc === "lifetime") return "Lifetime";
      if (!d) return "";
      if (trunc === "year") {
        const parts = calendarDateParts(d);
        return parts ? String(parts.year) : "";
      }
      if (trunc === "month") {
        const parts = calendarDateParts(d);
        if (parts) {
          const labelDate = new Date(
            `${parts.year}-${String(parts.month).padStart(2, "0")}-01T12:00:00`,
          );
          return labelDate.toLocaleDateString("en-US", {
            month: "short",
            year: "numeric",
          });
        }
      }
      const dt = d instanceof Date ? d : new Date(d);
      if (Number.isNaN(dt.getTime())) return String(d);
      const end = new Date(dt);
      end.setDate(end.getDate() + 6);
      return `${dt.toLocaleDateString("en-US", { month: "short", day: "numeric" })} – ${end.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
    };

    const result =
      trunc === "lifetime"
        ? await this.pool.query(
            `SELECT
               NULL::timestamptz AS bucket,
               ol.item_id,
               ol.quantity,
               ol.job_name,
               i.name AS item_name,
               i.type AS item_type
             FROM orders o
             JOIN order_lines ol ON ol.order_id = o.id
             JOIN items i ON i.id = ol.item_id
             WHERE lower(i.type) IN ('custom_paint', 'custom_stain')
               AND o.placed_at::date >= $1::date
               AND o.placed_at::date <= $2::date
             ORDER BY o.placed_at ASC`,
            [from, to],
          )
        : await this.pool.query(
            `SELECT
               date_trunc($1, (o.placed_at::date)::timestamp) AS bucket,
               ol.item_id,
               ol.quantity,
               ol.job_name,
               i.name AS item_name,
               i.type AS item_type
             FROM orders o
             JOIN order_lines ol ON ol.order_id = o.id
             JOIN items i ON i.id = ol.item_id
             WHERE lower(i.type) IN ('custom_paint', 'custom_stain')
               AND o.placed_at::date >= $2::date
               AND o.placed_at::date <= $3::date
             ORDER BY o.placed_at ASC`,
            [trunc, from, to],
          );

    const byJobMap = new Map();
    const byColorMap = new Map();
    const bucketMap = new Map();
    let totalQuantity = 0;
    let lineCount = 0;

    const ensureJob = (jobName) => {
      const key = jobName || "(No job)";
      if (!byJobMap.has(key)) {
        byJobMap.set(key, {
          jobName: key,
          totalQuantity: 0,
          colors: new Map(),
        });
      }
      return byJobMap.get(key);
    };

    const ensureColor = (itemId, itemName, itemType) => {
      const id = String(itemId);
      if (!byColorMap.has(id)) {
        byColorMap.set(id, {
          itemId: id,
          itemName: itemName || id,
          type: itemType || "custom_paint",
          totalQuantity: 0,
          checkoutGallons: 0,
          usageGallons: 0,
          jobs: new Map(),
        });
      }
      return byColorMap.get(id);
    };

    const ensureBucket = (bucketDate) => {
      if (trunc === "lifetime") {
        const key = "lifetime";
        if (!bucketMap.has(key)) {
          bucketMap.set(key, {
            key,
            label: "Lifetime",
            totalQuantity: 0,
            checkoutGallons: 0,
            usageGallons: 0,
            colors: new Map(),
            checkoutByColor: new Map(),
            usageByColor: new Map(),
            jobs: new Map(),
          });
        }
        return bucketMap.get(key);
      }
      const key = bucketDate
        ? Database.bucketKeyFromDate(bucketDate, trunc)
        : "unknown";
      if (!bucketMap.has(key)) {
        bucketMap.set(key, {
          key,
          label: formatBucketLabel(bucketDate),
          totalQuantity: 0,
          checkoutGallons: 0,
          usageGallons: 0,
          colors: new Map(),
          checkoutByColor: new Map(),
          usageByColor: new Map(),
          jobs: new Map(),
        });
      }
      return bucketMap.get(key);
    };

    let totalCheckout = 0;
    let totalUsage = 0;

    for (const row of result.rows) {
      const qty = parseStoredGallons(row.quantity) || 0;
      if (qty <= 0) continue;
      lineCount += 1;
      totalQuantity += qty;

      const itemId = String(row.item_id);
      const itemName = row.item_name || itemId;
      const itemType = (row.item_type || "custom_paint").toLowerCase();
      const jobName =
        row.job_name != null && String(row.job_name).trim() !== ""
          ? String(row.job_name).trim()
          : "(No job)";

      const job = ensureJob(jobName);
      job.totalQuantity += qty;
      const jobColor = job.colors.get(itemId) || {
        itemId,
        itemName,
        type: itemType,
        quantity: 0,
      };
      jobColor.quantity += qty;
      job.colors.set(itemId, jobColor);

      const color = ensureColor(itemId, itemName, itemType);
      color.totalQuantity += qty;
      color.jobs.set(jobName, (color.jobs.get(jobName) || 0) + qty);

      const bucket = ensureBucket(row.bucket);
      bucket.totalQuantity += qty;
      bucket.colors.set(
        itemId,
        (bucket.colors.get(itemId) || 0) + qty,
      );
      bucket.jobs.set(jobName, (bucket.jobs.get(jobName) || 0) + qty);
    }

    const qtyExpr = `ABS(COALESCE(
      NULLIF(TRIM(COALESCE(a.details::jsonb->>'quantityChange', '')), '')::double precision,
      0
    ))`;
    const actionTypeExpr = `COALESCE(a.details::jsonb->>'_actionType', '')`;
    const auditBucket =
      trunc === "lifetime"
        ? `NULL::timestamptz`
        : sqlPacificBucket("a.timestamp", trunc);
    const usageBucket =
      trunc === "lifetime"
        ? `NULL::timestamptz`
        : `date_trunc('${trunc}', (mu.entry_date::date)::timestamp)`;

    const [checkoutResult, usageResult] = await Promise.all([
      this.pool.query(
        `SELECT
           ${auditBucket} AS bucket,
           a.item_id,
           i.name AS item_name,
           i.type AS item_type,
           SUM(${qtyExpr})::float AS checkout_gallons
         FROM audit_log a
         JOIN items i ON i.id = a.item_id
         WHERE lower(i.type) IN ('custom_paint', 'custom_stain')
           AND (timezone('${REPORT_TZ}', a.timestamp::timestamptz))::date >= $1::date
           AND (timezone('${REPORT_TZ}', a.timestamp::timestamptz))::date <= $2::date
           AND (
             a.action = 'check_out'
             OR (a.action = 'update' AND ${actionTypeExpr} = 'check_out')
           )
         GROUP BY bucket, a.item_id, i.name, i.type`,
        [from, to],
      ),
      this.pool.query(
        `SELECT
           ${usageBucket} AS bucket,
           mu.item_id,
           COALESCE(i.name, mu.color_name, mu.item_id) AS item_name,
           COALESCE(i.type, mu.material_type, 'custom_paint') AS item_type,
           SUM(COALESCE(mu.qty_gallons, 0))::float AS usage_gallons
         FROM material_usage mu
         LEFT JOIN items i ON i.id = mu.item_id
         WHERE (mu.entry_date::date) >= $1::date
           AND (mu.entry_date::date) <= $2::date
           AND (
             lower(COALESCE(i.type, '')) IN ('custom_paint', 'custom_stain')
             OR lower(COALESCE(mu.material_type, '')) IN ('custom_paint', 'custom_stain')
           )
         GROUP BY bucket, mu.item_id, COALESCE(i.name, mu.color_name, mu.item_id),
                  COALESCE(i.type, mu.material_type, 'custom_paint')`,
        [from, to],
      ),
    ]);

    for (const row of checkoutResult.rows) {
      const qty = Math.round((parseFloat(row.checkout_gallons) || 0) * 10) / 10;
      if (qty <= 0) continue;
      totalCheckout += qty;
      const itemId = String(row.item_id || "");
      if (!itemId) continue;
      const color = ensureColor(
        itemId,
        row.item_name || itemId,
        (row.item_type || "custom_paint").toLowerCase(),
      );
      color.checkoutGallons += qty;
      const bucket = ensureBucket(row.bucket);
      bucket.checkoutGallons += qty;
      bucket.checkoutByColor.set(
        itemId,
        (bucket.checkoutByColor.get(itemId) || 0) + qty,
      );
    }

    for (const row of usageResult.rows) {
      const qty = Math.round((parseFloat(row.usage_gallons) || 0) * 10) / 10;
      if (qty <= 0) continue;
      totalUsage += qty;
      const itemId = String(row.item_id || "");
      if (!itemId) continue;
      const color = ensureColor(
        itemId,
        row.item_name || itemId,
        (row.item_type || "custom_paint").toLowerCase(),
      );
      color.usageGallons += qty;
      const bucket = ensureBucket(row.bucket);
      bucket.usageGallons += qty;
      bucket.usageByColor.set(
        itemId,
        (bucket.usageByColor.get(itemId) || 0) + qty,
      );
    }

    for (const periodDate of Database.enumerateReportPeriods(from, to, trunc)) {
      ensureBucket(periodDate);
    }
    if (trunc === "lifetime") {
      ensureBucket(null);
    }

    const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;

    const byJob = [...byJobMap.values()]
      .map((j) => ({
        jobName: j.jobName,
        totalQuantity: j.totalQuantity,
        colors: [...j.colors.values()].sort((a, b) =>
          String(a.itemName).localeCompare(String(b.itemName)),
        ),
      }))
      .sort((a, b) => b.totalQuantity - a.totalQuantity);

    const byColor = [...byColorMap.values()]
      .map((c) => ({
        itemId: c.itemId,
        itemName: c.itemName,
        type: c.type,
        totalQuantity: round1(c.totalQuantity),
        checkoutGallons: round1(c.checkoutGallons),
        usageGallons: round1(c.usageGallons),
        jobs: [...c.jobs.entries()]
          .map(([jobName, quantity]) => ({ jobName, quantity }))
          .sort((a, b) => b.quantity - a.quantity),
      }))
      .sort(
        (a, b) =>
          b.totalQuantity + b.checkoutGallons + b.usageGallons -
          (a.totalQuantity + a.checkoutGallons + a.usageGallons),
      );

    const sortedBuckets = [...bucketMap.values()].sort((a, b) =>
      a.key.localeCompare(b.key),
    );

    const bucketDetails = sortedBuckets.map((b) => {
      const ids = new Set([
        ...b.colors.keys(),
        ...b.checkoutByColor.keys(),
        ...b.usageByColor.keys(),
      ]);
      return {
        label: b.label,
        totalQuantity: round1(b.totalQuantity),
        checkoutGallons: round1(b.checkoutGallons),
        usageGallons: round1(b.usageGallons),
        colors: [...ids]
          .map((itemId) => {
            const c = byColorMap.get(itemId);
            return {
              itemId,
              itemName: c?.itemName || itemId,
              quantity: round1(b.colors.get(itemId) || 0),
              checkoutGallons: round1(b.checkoutByColor.get(itemId) || 0),
              usageGallons: round1(b.usageByColor.get(itemId) || 0),
            };
          })
          .sort(
            (a, b2) =>
              b2.quantity + b2.checkoutGallons + b2.usageGallons -
              (a.quantity + a.checkoutGallons + a.usageGallons),
          ),
        jobs: [...b.jobs.entries()]
          .map(([jobName, quantity]) => ({ jobName, quantity }))
          .sort((a, b2) => b2.quantity - a.quantity),
      };
    });

    return {
      from,
      to,
      groupBy: trunc,
      totals: {
        totalQuantity: round1(totalQuantity),
        checkoutGallons: round1(totalCheckout),
        usageGallons: round1(totalUsage),
        lineCount,
        colorCount: byColorMap.size,
        jobCount: byJobMap.size,
      },
      byJob,
      byColor,
      buckets: sortedBuckets.map((b) => b.label),
      bucketTotals: sortedBuckets.map((b) => round1(b.totalQuantity)),
      bucketCheckoutTotals: sortedBuckets.map((b) => round1(b.checkoutGallons)),
      bucketUsageTotals: sortedBuckets.map((b) => round1(b.usageGallons)),
      bucketDetails,
    };
  }

  static normalizeUsageMaterialType(raw) {
    const t = String(raw || "").toLowerCase().trim();
    if (t === "custom_paint" || t === "precat") return "paint";
    if (t === "custom_stain") return "stain";
    if (["paint", "primer", "clear", "stain"].includes(t)) return t;
    return null;
  }

  static emptyUsageByType() {
    return { paint: 0, primer: 0, clear: 0, stain: 0 };
  }

  static roundUsageByType(obj) {
    const out = Database.emptyUsageByType();
    for (const k of Object.keys(out)) {
      out[k] = Math.round((obj[k] || 0) * 10) / 10;
    }
    return out;
  }

  static bucketKeyFromDate(d, trunc) {
    const calKey = bucketKeyFromCalendarDate(d, trunc);
    if (calKey) return calKey;
    if (Number.isNaN(new Date(d).getTime())) return "unknown";
    return weekMondayKey(d);
  }

  /** All period starts from from→to (includes current incomplete month/week/day). */
  static enumerateReportPeriods(from, to, trunc) {
    const periods = [];
    const start = new Date(`${from}T12:00:00`);
    const end = new Date(`${to}T12:00:00`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      return periods;
    }

    if (trunc === "lifetime") {
      return periods;
    }

    if (trunc === "year") {
      let y = start.getFullYear();
      const endY = end.getFullYear();
      while (y <= endY) {
        periods.push(new Date(y, 0, 1, 12, 0, 0, 0));
        y += 1;
      }
      return periods;
    }

    if (trunc === "day") {
      const cur = new Date(start);
      while (cur <= end) {
        periods.push(new Date(cur));
        cur.setDate(cur.getDate() + 1);
      }
      return periods;
    }

    if (trunc === "month") {
      let y = start.getFullYear();
      let m = start.getMonth();
      const endY = end.getFullYear();
      const endM = end.getMonth();
      while (y < endY || (y === endY && m <= endM)) {
        periods.push(new Date(y, m, 1, 12, 0, 0, 0));
        m += 1;
        if (m > 11) {
          m = 0;
          y += 1;
        }
      }
      return periods;
    }

    const mondayStart = (d) => {
      const cur = new Date(d);
      cur.setHours(12, 0, 0, 0);
      const day = cur.getDay();
      cur.setDate(cur.getDate() - ((day + 6) % 7));
      return cur;
    };
    let cur = mondayStart(start);
    const endWeek = mondayStart(end);
    while (cur <= endWeek) {
      periods.push(new Date(cur));
      cur.setDate(cur.getDate() + 7);
    }
    return periods;
  }

  /**
   * Aggregated metrics for Reports screen (week or month buckets).
   */
  async getReportsSummary(fromDate, toDate, groupBy = "week") {
    const trunc =
      groupBy === "month"
        ? "month"
        : groupBy === "day"
          ? "day"
          : groupBy === "year"
            ? "year"
            : groupBy === "lifetime"
              ? "lifetime"
              : "week";
    const from =
      fromDate ||
      todayReportIso(new Date(Date.now() - 84 * 86400000));
    const to = toDate || todayReportIso();

    const auditBucket = sqlPacificBucket("timestamp", trunc);
    const orderBucket = sqlPacificBucket("o.placed_at", trunc);
    const usageBucket = sqlDateBucket("entry_date", trunc);
    const usageTypeBucket = sqlDateBucket("mu.entry_date", trunc);

    // Aggregate in SQL (much faster than shipping every audit row to Node)
    const qtyExpr = `ABS(COALESCE(
      NULLIF(TRIM(COALESCE(details::jsonb->>'quantityChange', '')), '')::double precision,
      0
    ))`;
    const actionTypeExpr = `COALESCE(details::jsonb->>'_actionType', '')`;

    const [auditRows, orderRows, usageRows, usageTypeRows] = await Promise.all([
      this.pool.query(
        `SELECT
           ${auditBucket} AS bucket,
           SUM(
             CASE
               WHEN action = 'check_out'
                 OR (action = 'update' AND ${actionTypeExpr} = 'check_out')
               THEN ${qtyExpr}
               ELSE 0
             END
           )::float AS checkout_gallons,
           SUM(
             CASE
               WHEN action = 'receiving'
                 OR (action = 'update' AND ${actionTypeExpr} = 'receiving')
               THEN ${qtyExpr}
               ELSE 0
             END
           )::float AS receiving_gallons
         FROM audit_log
         WHERE (timezone('${REPORT_TZ}', timestamp::timestamptz))::date >= $1::date
           AND (timezone('${REPORT_TZ}', timestamp::timestamptz))::date <= $2::date
           AND (
             action IN ('check_out', 'receiving')
             OR (
               action = 'update'
               AND ${actionTypeExpr} IN ('check_out', 'receiving')
             )
           )
         GROUP BY bucket
         ORDER BY bucket ASC`,
        [from, to],
      ),
      this.pool.query(
        `SELECT
           ${orderBucket} AS bucket,
           COALESCE(SUM(ol.quantity), 0)::float AS order_quantity,
           COALESCE(SUM(ol.quantity * COALESCE(i.price, 0)), 0)::float AS order_value
         FROM orders o
         JOIN order_lines ol ON ol.order_id = o.id
         LEFT JOIN items i ON i.id = ol.item_id
         WHERE (timezone('${REPORT_TZ}', o.placed_at::timestamptz))::date >= $1::date
           AND (timezone('${REPORT_TZ}', o.placed_at::timestamptz))::date <= $2::date
         GROUP BY bucket
         ORDER BY bucket ASC`,
        [from, to],
      ),
      this.pool.query(
        `SELECT
           ${usageBucket} AS bucket,
           COALESCE(SUM(qty_gallons), 0)::float AS usage_gallons,
           COUNT(*)::int AS usage_count,
           COALESCE(SUM(qty_gallons * COALESCE(i.price, 0)), 0)::float AS usage_value
         FROM material_usage
         LEFT JOIN items i ON i.id = material_usage.item_id
         WHERE (entry_date::date) >= $1::date
           AND (entry_date::date) <= $2::date
         GROUP BY bucket
         ORDER BY bucket ASC`,
        [from, to],
      ),
      this.pool.query(
        `SELECT
           ${usageTypeBucket} AS bucket,
           COALESCE(NULLIF(LOWER(TRIM(mu.material_type)), ''), LOWER(i.type), '') AS mat_type,
           COALESCE(SUM(mu.qty_gallons), 0)::float AS usage_gallons,
           COALESCE(SUM(mu.qty_gallons * COALESCE(i.price, 0)), 0)::float AS usage_value
         FROM material_usage mu
         LEFT JOIN items i ON i.id = mu.item_id
         WHERE (mu.entry_date::date) >= $1::date
           AND (mu.entry_date::date) <= $2::date
         GROUP BY bucket, mat_type`,
        [from, to],
      ),
    ]);

    const bucketMap = new Map();

    const ensureBucket = (key, label) => {
      if (!bucketMap.has(key)) {
        bucketMap.set(key, {
          key,
          label,
          checkoutGallons: 0,
          receivingGallons: 0,
          orderQuantity: 0,
          orderValue: 0,
          materialUsageGallons: 0,
          materialUsageCount: 0,
          materialUsageValue: 0,
          materialUsageByType: Database.emptyUsageByType(),
          materialUsageValueByType: Database.emptyUsageByType(),
        });
      }
      return bucketMap.get(key);
    };

    const formatBucketLabel = (d) => {
      if (!d) return "";
      const key = Database.bucketKeyFromDate(d, trunc);
      if (trunc === "lifetime" || key === "lifetime") return "Lifetime";
      if (trunc === "year" && /^\d{4}$/.test(String(key))) return String(key);
      if (trunc === "month" && /^\d{4}-\d{2}$/.test(key)) {
        const [y, mo] = key.split("-");
        const dt = new Date(`${y}-${mo}-01T12:00:00`);
        return dt.toLocaleDateString("en-US", { month: "short", year: "numeric" });
      }
      if (trunc === "day" && /^\d{4}-\d{2}-\d{2}$/.test(key)) {
        const dt = new Date(`${key}T12:00:00`);
        return dt.toLocaleDateString("en-US", {
          weekday: "short",
          month: "short",
          day: "numeric",
          year: "numeric",
        });
      }
      if (trunc === "week" && /^\d{4}-\d{2}-\d{2}$/.test(key)) {
        const start = new Date(`${key}T12:00:00`);
        const end = new Date(start);
        end.setDate(end.getDate() + 6);
        return `${start.toLocaleDateString("en-US", { month: "short", day: "numeric" })} – ${end.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
      }
      const dt = d instanceof Date ? d : new Date(d);
      if (Number.isNaN(dt.getTime())) return String(d);
      if (trunc === "year") {
        return String(dt.getFullYear());
      }
      if (trunc === "month") {
        return dt.toLocaleDateString("en-US", { month: "short", year: "numeric" });
      }
      if (trunc === "day") {
        return dt.toLocaleDateString("en-US", {
          weekday: "short",
          month: "short",
          day: "numeric",
          year: "numeric",
        });
      }
      const end = new Date(dt);
      end.setDate(end.getDate() + 6);
      return `${dt.toLocaleDateString("en-US", { month: "short", day: "numeric" })} – ${end.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
    };

    const rowBucket = (bucket) => {
      const key = bucket
        ? Database.bucketKeyFromDate(bucket, trunc)
        : "unknown";
      return ensureBucket(key, formatBucketLabel(bucket));
    };

    for (const row of auditRows.rows) {
      const b = rowBucket(row.bucket);
      b.checkoutGallons += parseFloat(row.checkout_gallons) || 0;
      b.receivingGallons += parseFloat(row.receiving_gallons) || 0;
    }

    for (const row of orderRows.rows) {
      const b = rowBucket(row.bucket);
      b.orderQuantity += parseFloat(row.order_quantity) || 0;
      b.orderValue += parseFloat(row.order_value) || 0;
    }

    for (const row of usageRows.rows) {
      const b = rowBucket(row.bucket);
      b.materialUsageGallons += parseFloat(row.usage_gallons) || 0;
      b.materialUsageCount += parseInt(row.usage_count, 10) || 0;
      b.materialUsageValue += parseFloat(row.usage_value) || 0;
    }

    for (const row of usageTypeRows.rows) {
      const b = rowBucket(row.bucket);
      const matType = Database.normalizeUsageMaterialType(row.mat_type);
      const gal = parseFloat(row.usage_gallons) || 0;
      if (matType && gal > 0) {
        b.materialUsageByType[matType] += gal;
      }
      const typeValue = parseFloat(row.usage_value) || 0;
      if (matType && typeValue > 0) {
        b.materialUsageValueByType[matType] += typeValue;
      }
    }

    for (const periodDate of Database.enumerateReportPeriods(from, to, trunc)) {
      rowBucket(periodDate);
    }

    const sorted = [...bucketMap.values()].sort((a, b) =>
      a.key.localeCompare(b.key),
    );

    const totals = sorted.reduce(
      (acc, b) => {
        acc.checkoutGallons += b.checkoutGallons;
        acc.receivingGallons += b.receivingGallons;
        acc.orderQuantity += b.orderQuantity;
        acc.orderValue += b.orderValue;
        acc.materialUsageGallons += b.materialUsageGallons;
        acc.materialUsageCount += b.materialUsageCount;
        acc.materialUsageValue += b.materialUsageValue;
        for (const k of Object.keys(acc.materialUsageByType)) {
          acc.materialUsageByType[k] += b.materialUsageByType[k] || 0;
          acc.materialUsageValueByType[k] += b.materialUsageValueByType[k] || 0;
        }
        return acc;
      },
      {
        checkoutGallons: 0,
        receivingGallons: 0,
        orderQuantity: 0,
        orderValue: 0,
        materialUsageGallons: 0,
        materialUsageCount: 0,
        materialUsageValue: 0,
        materialUsageByType: Database.emptyUsageByType(),
        materialUsageValueByType: Database.emptyUsageByType(),
      },
    );
    totals.materialUsageByType = Database.roundUsageByType(
      totals.materialUsageByType,
    );
    totals.materialUsageValueByType = Database.roundUsageByType(
      totals.materialUsageValueByType,
    );

    const bucketDetails = sorted.map((b) => ({
      label: b.label,
      checkoutGallons: Math.round(b.checkoutGallons * 10) / 10,
      receivingGallons: Math.round(b.receivingGallons * 10) / 10,
      orderQuantity: Math.round(b.orderQuantity),
      orderValue: Math.round(b.orderValue * 100) / 100,
      materialUsageGallons: Math.round(b.materialUsageGallons * 10) / 10,
      materialUsageCount: b.materialUsageCount,
      materialUsageValue: Math.round(b.materialUsageValue * 100) / 100,
      materialUsageByType: Database.roundUsageByType(b.materialUsageByType),
      materialUsageValueByType: Database.roundUsageByType(b.materialUsageValueByType),
    }));

    return {
      from,
      to,
      groupBy: trunc,
      buckets: sorted.map((b) => b.label),
      checkoutGallons: sorted.map((b) => Math.round(b.checkoutGallons * 10) / 10),
      receivingGallons: sorted.map((b) => Math.round(b.receivingGallons * 10) / 10),
      orderQuantity: sorted.map((b) => Math.round(b.orderQuantity)),
      orderValue: sorted.map((b) => Math.round(b.orderValue * 100) / 100),
      materialUsageGallons: sorted.map((b) => Math.round(b.materialUsageGallons * 10) / 10),
      materialUsageCount: sorted.map((b) => b.materialUsageCount),
      materialUsageValue: sorted.map((b) => Math.round(b.materialUsageValue * 100) / 100),
      bucketDetails,
      totals,
    };
  }

  /**
   * Per-item activity for Reports color search (aggregated in SQL).
   */
  async getReportsItemActivity(fromDate, toDate) {
    const from =
      fromDate || todayReportIso(new Date(Date.now() - 84 * 86400000));
    const to = toDate || todayReportIso();

    const qtyExpr = `ABS(COALESCE(
      NULLIF(TRIM(COALESCE(details::jsonb->>'quantityChange', '')), '')::double precision,
      0
    ))`;
    const actionTypeExpr = `COALESCE(details::jsonb->>'_actionType', '')`;

    const [auditRows, orderRows, usageRows, items] = await Promise.all([
      this.pool.query(
        `SELECT
           TRIM("itemId") AS item_id,
           SUM(
             CASE
               WHEN action = 'check_out'
                 OR (action = 'update' AND ${actionTypeExpr} = 'check_out')
               THEN ${qtyExpr}
               ELSE 0
             END
           )::float AS checkout_gallons,
           SUM(
             CASE
               WHEN action = 'receiving'
                 OR (action = 'update' AND ${actionTypeExpr} = 'receiving')
               THEN ${qtyExpr}
               ELSE 0
             END
           )::float AS receiving_gallons
         FROM audit_log
         WHERE (timezone('${REPORT_TZ}', timestamp::timestamptz))::date >= $1::date
           AND (timezone('${REPORT_TZ}', timestamp::timestamptz))::date <= $2::date
           AND TRIM(COALESCE("itemId", '')) <> ''
           AND (
             action IN ('check_out', 'receiving')
             OR (
               action = 'update'
               AND ${actionTypeExpr} IN ('check_out', 'receiving')
             )
           )
         GROUP BY TRIM("itemId")`,
        [from, to],
      ),
      this.pool.query(
        `SELECT
           TRIM(ol.item_id) AS item_id,
           COALESCE(SUM(ol.quantity), 0)::float AS order_quantity,
           COALESCE(SUM(ol.quantity * COALESCE(i.price, 0)), 0)::float AS order_value
         FROM orders o
         JOIN order_lines ol ON ol.order_id = o.id
         LEFT JOIN items i ON i.id = ol.item_id
         WHERE (timezone('${REPORT_TZ}', o.placed_at::timestamptz))::date >= $1::date
           AND (timezone('${REPORT_TZ}', o.placed_at::timestamptz))::date <= $2::date
           AND TRIM(COALESCE(ol.item_id, '')) <> ''
         GROUP BY TRIM(ol.item_id)`,
        [from, to],
      ),
      this.pool.query(
        `SELECT
           TRIM(item_id) AS item_id,
           COALESCE(SUM(qty_gallons), 0)::float AS usage_gallons
         FROM material_usage
         WHERE (entry_date::date) >= $1::date
           AND (entry_date::date) <= $2::date
           AND TRIM(COALESCE(item_id, '')) <> ''
         GROUP BY TRIM(item_id)`,
        [from, to],
      ),
      this.pool.query(
        `SELECT id, name, type, external_code, price, quantity, "minQuantity" AS min_quantity
         FROM items ORDER BY name ASC NULLS LAST`,
      ),
    ]);

    const stats = new Map();
    const ensure = (itemId) => {
      const id = String(itemId || "").trim();
      if (!id) return null;
      if (!stats.has(id)) {
        stats.set(id, {
          itemId: id,
          name: id,
          type: "",
          external_code: "",
          checkoutGallons: 0,
          receivingGallons: 0,
          orderQuantity: 0,
          orderValue: 0,
          usageGallons: 0,
          quantity: 0,
          minQuantity: null,
          price: 0,
        });
      }
      return stats.get(id);
    };

    for (const item of items.rows) {
      const entry = ensure(item.id);
      if (!entry) continue;
      entry.name = item.name || item.id;
      entry.type = item.type || "";
      entry.external_code = item.external_code || "";
      entry.quantity = Number(item.quantity) || 0;
      entry.minQuantity = item.min_quantity == null ? null : Number(item.min_quantity);
      entry.price = Number(item.price) || 0;
    }

    for (const row of auditRows.rows) {
      const entry = ensure(row.item_id);
      if (!entry) continue;
      entry.checkoutGallons += parseFloat(row.checkout_gallons) || 0;
      entry.receivingGallons += parseFloat(row.receiving_gallons) || 0;
    }
    for (const row of orderRows.rows) {
      const entry = ensure(row.item_id);
      if (!entry) continue;
      entry.orderQuantity += parseFloat(row.order_quantity) || 0;
      entry.orderValue += parseFloat(row.order_value) || 0;
    }
    for (const row of usageRows.rows) {
      const entry = ensure(row.item_id);
      if (!entry) continue;
      entry.usageGallons += parseFloat(row.usage_gallons) || 0;
    }

    return [...stats.values()]
      .map((row) => ({
        ...row,
        checkoutGallons: Math.round(row.checkoutGallons * 10) / 10,
        receivingGallons: Math.round(row.receivingGallons * 10) / 10,
        orderQuantity: Math.round(row.orderQuantity * 10) / 10,
        orderValue: Math.round(row.orderValue * 100) / 100,
        usageGallons: Math.round(row.usageGallons * 10) / 10,
      }))
      .sort((a, b) =>
        String(a.name || a.itemId).localeCompare(String(b.name || b.itemId)),
      );
  }

  /**
   * Suggested on-hand stock for standard colors + AP materials
   * (primer / clear / catalyst): 2 weeks of consumption based on the
   * last ~6 months of inventory check-outs. Customs excluded.
   */
  async getStockEstimates({ itemId = null, lookbackDays = 182, targetWeeks = 2 } = {}) {
    const days = Math.max(1, Math.round(Number(lookbackDays) || 182));
    const weeks = Math.max(0.1, Number(targetWeeks) || 2);
    const eligibleTypes = [
      "paint",
      "precat",
      "stain",
      "dye",
      "primer",
      "clear",
      "catalyst",
    ];
    const fromIso = todayReportIso(
      new Date(Date.now() - days * 86400000),
    );
    const toIso = todayReportIso();
    const qtyExpr = `ABS(COALESCE(
      NULLIF(TRIM(COALESCE(details::jsonb->>'quantityChange', '')), '')::double precision,
      0
    ))`;
    const actionTypeExpr = `COALESCE(details::jsonb->>'_actionType', '')`;

    const params = [fromIso, toIso];
    let itemFilter = "";
    if (itemId != null && String(itemId).trim() !== "") {
      params.push(String(itemId).trim());
      itemFilter = ` AND TRIM("itemId") = $${params.length}`;
    }

    const [checkoutResult, items] = await Promise.all([
      this.pool.query(
        `SELECT
           TRIM("itemId") AS item_id,
           SUM(${qtyExpr})::float AS consumed_gal
         FROM audit_log
         WHERE (timezone('${REPORT_TZ}', timestamp::timestamptz))::date >= $1::date
           AND (timezone('${REPORT_TZ}', timestamp::timestamptz))::date <= $2::date
           AND TRIM(COALESCE("itemId", '')) <> ''
           AND (
             action = 'check_out'
             OR (
               action = 'update'
               AND ${actionTypeExpr} = 'check_out'
             )
           )
           ${itemFilter}
         GROUP BY TRIM("itemId")`,
        params,
      ),
      this.getAllItems(),
    ]);

    const consumedById = new Map();
    for (const row of checkoutResult.rows) {
      const id = String(row.item_id || "").trim();
      if (!id) continue;
      consumedById.set(id, parseFloat(row.consumed_gal) || 0);
    }

    const eligible = (items || []).filter((it) => {
      const t = String(it.type || "").toLowerCase().trim();
      if (!eligibleTypes.includes(t)) return false;
      if (itemId != null && String(itemId).trim() !== "") {
        return String(it.id).trim() === String(itemId).trim();
      }
      return true;
    });

    const suggestedFrom = (consumed) => {
      const total = Number(consumed);
      if (!Number.isFinite(total) || total <= 0) return 0;
      return Math.round((total / days) * weeks * 7 * 10) / 10;
    };

    const weeksInWindow = days / 7;
    const monthsInWindow = days / 30.44;

    return eligible
      .map((it) => {
        const id = String(it.id).trim();
        const consumed = consumedById.get(id) || 0;
        const suggested = suggestedFrom(consumed);
        const avgPerWeek =
          consumed > 0 && weeksInWindow > 0
            ? Math.round((consumed / weeksInWindow) * 10) / 10
            : 0;
        const avgPerMonth =
          consumed > 0 && monthsInWindow > 0
            ? Math.round((consumed / monthsInWindow) * 10) / 10
            : 0;
        const current = Number(it.quantity) || 0;
        return {
          itemId: id,
          name: it.name || id,
          type: it.type || "",
          currentQuantity: current,
          minQuantity:
            it.minQuantity != null && it.minQuantity !== ""
              ? Number(it.minQuantity)
              : null,
          consumedGallons: Math.round(consumed * 10) / 10,
          avgPerWeek,
          avgPerMonth,
          suggestedStock: suggested,
          shortfall: Math.max(0, Math.round((suggested - current) * 10) / 10),
          lookbackDays: days,
          targetWeeks: weeks,
        };
      })
      .sort((a, b) =>
        String(a.name || a.itemId).localeCompare(String(b.name || b.itemId)),
      );
  }

  close() {
    return this.pool.end();
  }
}

const db = new Database();

module.exports = db;
module.exports.Database = Database;
