-- Alt Tokens - D1 schema (fresh install)
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  pass_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  balance REAL NOT NULL DEFAULT 0,      -- ALT balance (internal ledger)
  banned INTEGER NOT NULL DEFAULT 0,
  fails INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  wallet_id TEXT UNIQUE,
  last_seen INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('price', '1.00'),                 -- coin per 1 ALT
  ('deposit_address', ''),
  ('p2p_fee', '1'),                  -- % fee charged to the buyer when a P2P order completes
  ('min_deposit', '10'),
  ('deposit_coin', 'USDT'),          -- label shown to users (USDT, USDC, ...)
  ('deposit_network', 'BEP20 (BSC)'),
  ('deposit_qr', '');                -- QR image (data URL) uploaded by admin

CREATE TABLE IF NOT EXISTS deposits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  usdt REAL NOT NULL,                -- amount paid, in the deposit coin
  price REAL NOT NULL,               -- price locked at submission time
  alt REAL NOT NULL,
  txhash TEXT,
  proof TEXT,                        -- payment screenshot (data URL)
  status TEXT NOT NULL DEFAULT 'pending',  -- pending | approved | rejected | awaiting (card payment not yet confirmed)
  method TEXT NOT NULL DEFAULT 'crypto',   -- crypto | gateway | cdm
  inr REAL,                          -- rupees paid (gateway and cdm)
  gw_order TEXT,                     -- Razorpay order id
  gw_payment TEXT,                   -- Razorpay payment id, unique so it can only credit once
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_dep_gwpay ON deposits(gw_payment);

CREATE TABLE IF NOT EXISTS ads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  total REAL NOT NULL,
  remaining REAL NOT NULL,
  price REAL NOT NULL,
  currency TEXT NOT NULL,
  methods TEXT NOT NULL,
  pay_details TEXT NOT NULL DEFAULT '',
  pay_qr TEXT NOT NULL DEFAULT '',   -- seller's payment QR (data URL)
  min_amount REAL NOT NULL,
  max_amount REAL NOT NULL,
  terms TEXT,
  status TEXT NOT NULL DEFAULT 'open', -- open | cancelled
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ad_id INTEGER NOT NULL,
  buyer_id INTEGER NOT NULL,
  seller_id INTEGER NOT NULL,
  amount REAL NOT NULL,
  fiat_total REAL NOT NULL,
  currency TEXT NOT NULL,
  methods TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | paid | released | cancelled | disputed | refunded
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- P2P order chat (sender_id 0 = system message)
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL,
  sender_id INTEGER NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  image TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_reads (
  order_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  last_id INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (order_id, user_id)
);

-- Support tickets and P2P disputes
CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  order_id INTEGER,
  kind TEXT NOT NULL DEFAULT 'support',   -- support | dispute
  subject TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',    -- open | closed
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ticket_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL,
  sender TEXT NOT NULL,                   -- user | admin
  sender_id INTEGER NOT NULL DEFAULT 0,
  text TEXT NOT NULL DEFAULT '',
  image TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ads_open ON ads(status, remaining);
CREATE INDEX IF NOT EXISTS idx_orders_users ON orders(buyer_id, seller_id);
CREATE INDEX IF NOT EXISTS idx_deposits_user ON deposits(user_id);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, id);
CREATE INDEX IF NOT EXISTS idx_msg_order ON messages(order_id, id);
CREATE INDEX IF NOT EXISTS idx_tickets_user ON tickets(user_id, status);
CREATE INDEX IF NOT EXISTS idx_tmsg_ticket ON ticket_messages(ticket_id, id);

CREATE TABLE IF NOT EXISTS transfers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  from_id INTEGER NOT NULL,
  to_id INTEGER NOT NULL,
  amount REAL NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_transfers_from ON transfers(from_id, id);
CREATE INDEX IF NOT EXISTS idx_transfers_to ON transfers(to_id, id);

CREATE TABLE IF NOT EXISTS loans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  principal REAL NOT NULL,
  collateral REAL NOT NULL DEFAULT 0,   -- ALT held from the borrower's wallet until the loan is repaid
  rate REAL NOT NULL,                   -- yearly interest percent
  periods INTEGER NOT NULL,             -- number of EMIs
  period_days INTEGER NOT NULL,         -- days between EMIs
  type TEXT NOT NULL DEFAULT 'reducing',
  emi REAL NOT NULL,
  total REAL NOT NULL,
  paid REAL NOT NULL DEFAULT 0,
  paid_count INTEGER NOT NULL DEFAULT 0,
  late_fees REAL NOT NULL DEFAULT 0,
  late_for INTEGER NOT NULL DEFAULT 0,
  seized REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',  -- pending | active | closed | rejected | defaulted
  next_due INTEGER,
  created_at INTEGER NOT NULL,
  approved_at INTEGER,
  closed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_loans_user ON loans(user_id, status);
CREATE INDEX IF NOT EXISTS idx_loans_due ON loans(status, next_due);
CREATE TABLE IF NOT EXISTS loan_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  loan_id INTEGER NOT NULL,
  amount REAL NOT NULL,
  kind TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
