/**
 * Database schema, applied in order and recorded in _migrations.
 * Add a new entry for any change; never edit an applied one.
 */
export const MIGRATIONS: { name: string; statements: string[] }[] = [
  {
    name: '0001_portal',
    statements: [
      `CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  business_name TEXT NOT NULL DEFAULT '',
  gstin TEXT NOT NULL DEFAULT '',
  state_code TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  referred_by TEXT REFERENCES users(id),
  created_at INTEGER NOT NULL
)`,
      `CREATE TABLE resellers (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  code TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'suspended', 'rejected')),
  company TEXT NOT NULL DEFAULT '',
  gstin TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  payout_details TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  commission_pct REAL NOT NULL DEFAULT 0
    CHECK (commission_pct >= 0 AND commission_pct <= 50),
  discount_pct REAL NOT NULL DEFAULT 0
    CHECK (discount_pct >= 0 AND discount_pct <= 60),
  created_at INTEGER NOT NULL,
  decided_at INTEGER
)`,
      `CREATE TABLE login_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
)`,
      `CREATE INDEX login_codes_email ON login_codes (email, created_at)`,
      `CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  is_admin INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
)`,
      `CREATE INDEX sessions_user ON sessions (user_id)`,
      `CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
)`,
      `CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('licence', 'renewal', 'credits')),
  plan_id TEXT NOT NULL,
  plan_name TEXT NOT NULL,
  months INTEGER NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity >= 1),
  unit_price INTEGER NOT NULL,
  taxable INTEGER NOT NULL,
  cgst INTEGER NOT NULL,
  sgst INTEGER NOT NULL,
  igst INTEGER NOT NULL,
  total INTEGER NOT NULL,
  renew_licence_id TEXT,
  referrer_id TEXT REFERENCES users(id),
  email TEXT NOT NULL,
  business_name TEXT NOT NULL,
  gstin TEXT NOT NULL DEFAULT '',
  state_code TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'created'
    CHECK (status IN ('created', 'paid', 'cancelled')),
  provider TEXT NOT NULL,
  provider_session TEXT NOT NULL DEFAULT '',
  payment_ref TEXT NOT NULL DEFAULT '',
  claim TEXT,
  invoice_no TEXT UNIQUE,
  paid_at INTEGER,
  created_at INTEGER NOT NULL
)`,
      `CREATE INDEX orders_user ON orders (user_id, created_at)`,
      `CREATE INDEX orders_status ON orders (status, created_at)`,
      `CREATE TABLE licences (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  owner_id TEXT NOT NULL REFERENCES users(id),
  email TEXT NOT NULL,
  business_name TEXT NOT NULL,
  plan_name TEXT NOT NULL,
  issued_date TEXT NOT NULL,
  expires_date TEXT,
  source TEXT NOT NULL CHECK (source IN ('order', 'reseller', 'admin')),
  order_id TEXT REFERENCES orders(id),
  reseller_id TEXT REFERENCES users(id),
  renews_id TEXT REFERENCES licences(id),
  renewed_by TEXT REFERENCES licences(id),
  note TEXT NOT NULL DEFAULT '',
  revoked_at INTEGER,
  revoke_reason TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
)`,
      `CREATE INDEX licences_owner ON licences (owner_id)`,
      `CREATE INDEX licences_reseller ON licences (reseller_id)`,
      `CREATE INDEX licences_order ON licences (order_id)`,
      `CREATE TABLE credits (
  id TEXT PRIMARY KEY,
  reseller_id TEXT NOT NULL REFERENCES users(id),
  order_id TEXT REFERENCES orders(id),
  plan_name TEXT NOT NULL,
  months INTEGER NOT NULL,
  licence_id TEXT UNIQUE REFERENCES licences(id),
  allocated_at INTEGER,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
)`,
      `CREATE INDEX credits_reseller ON credits (reseller_id, licence_id)`,
      `CREATE TABLE commissions (
  id TEXT PRIMARY KEY,
  reseller_id TEXT NOT NULL REFERENCES users(id),
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
  amount INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'paid', 'void')),
  payout_ref TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  paid_at INTEGER
)`,
      `CREATE INDEX commissions_reseller ON commissions (reseller_id, status)`,
      `CREATE TABLE devices (
  licence_id TEXT NOT NULL REFERENCES licences(id),
  machine TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  app_version TEXT NOT NULL DEFAULT '',
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  hidden_at INTEGER,
  PRIMARY KEY (licence_id, machine)
)`,
      `CREATE TABLE trials (
  machine TEXT PRIMARY KEY,
  started TEXT NOT NULL
)`,
      `CREATE TABLE counters (
  name TEXT PRIMARY KEY,
  value INTEGER NOT NULL
)`,
      `CREATE TABLE audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT ''
)`,
      `CREATE INDEX audit_at ON audit (at)`,
    ],
  },
  {
    name: '0002_hardening',
    statements: [
      `ALTER TABLE orders ADD COLUMN seller_json TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE orders ADD COLUMN gst_rate REAL`,
    ],
  },
  {
    name: '0003_gstin',
    statements: [
      // GSTIN lookups for the desktop app, cached so a party looked up
      // twice costs one paid verification.
      `CREATE TABLE gstin_cache (
  gstin TEXT PRIMARY KEY,
  found INTEGER NOT NULL,
  details_json TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
)`,
    ],
  },
  {
    name: '0004_device_limit',
    statements: [
      // How many computers may use a key at once. A computer holds a seat
      // while it is not removed (devices.hidden_at IS NULL) and has checked
      // in within the last SEAT_DAYS; older seats free themselves, because
      // the app stops trusting its own seat after that long offline.
      `ALTER TABLE licences ADD COLUMN max_devices INTEGER NOT NULL DEFAULT 3`,
      // Computers removed from a key, so customers can be held to a few
      // removals a month and can't rotate one key around many people.
      `CREATE TABLE device_removals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  licence_id TEXT NOT NULL REFERENCES licences(id),
  machine TEXT NOT NULL,
  by TEXT NOT NULL,
  at INTEGER NOT NULL
)`,
      `CREATE INDEX device_removals_licence ON device_removals (licence_id, at)`,
    ],
  },
];
