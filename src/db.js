'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA_VERSION = 2;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT    NOT NULL,
  email         TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT    NOT NULL,
  role          TEXT    NOT NULL CHECK (role IN ('requester', 'donor', 'admin')),
  bio           TEXT    NOT NULL DEFAULT '',
  tax_code      TEXT    NOT NULL DEFAULT '',   -- codice fiscale / P.IVA, for donation receipts
  created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT    PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS requests (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title          TEXT    NOT NULL,
  category       TEXT    NOT NULL,
  description    TEXT    NOT NULL,
  amount_cents   INTEGER NOT NULL CHECK (amount_cents > 0),
  creditor_name  TEXT    NOT NULL,
  creditor_iban  TEXT    NOT NULL,
  payment_ref    TEXT    NOT NULL DEFAULT '',
  isee           TEXT    NOT NULL DEFAULT '',   -- optional, visible to owner and verifiers only
  due_date       TEXT,
  anonymous      INTEGER NOT NULL DEFAULT 0,
  status         TEXT    NOT NULL DEFAULT 'pending_review'
                 CHECK (status IN ('pending_review', 'open', 'funded', 'paid', 'rejected')),
  reject_reason  TEXT    NOT NULL DEFAULT '',
  document_file  TEXT,
  document_name  TEXT,
  document_mime  TEXT,
  created_at     TEXT    NOT NULL DEFAULT (datetime('now')),
  reviewed_at    TEXT,
  paid_at        TEXT
);

-- Donations to the Foundation. request_id NULL means the general fund.
CREATE TABLE IF NOT EXISTS pledges (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id   INTEGER REFERENCES requests(id),  -- requests with donations cannot be deleted
  donor_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  method       TEXT    NOT NULL DEFAULT 'card' CHECK (method IN ('card', 'transfer')),
  message      TEXT    NOT NULL DEFAULT '',
  anonymous    INTEGER NOT NULL DEFAULT 0,
  no_relation  INTEGER NOT NULL DEFAULT 0,   -- donor declared no family/business tie with the beneficiary
  donor_name   TEXT    NOT NULL DEFAULT '',  -- receipt snapshot
  donor_tax_code TEXT  NOT NULL DEFAULT '',  -- receipt snapshot
  created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- General-fund money the Foundation assigns to a request.
CREATE TABLE IF NOT EXISTS fund_allocations (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id   INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Voluntary contributions to the platform itself (not deductible).
CREATE TABLE IF NOT EXISTS tips (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  pledge_id    INTEGER REFERENCES pledges(id) ON DELETE SET NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  message      TEXT    NOT NULL DEFAULT '',
  created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_requests_status ON requests(status);
CREATE INDEX IF NOT EXISTS idx_pledges_request ON pledges(request_id);
CREATE INDEX IF NOT EXISTS idx_pledges_donor   ON pledges(donor_id);
CREATE INDEX IF NOT EXISTS idx_alloc_request   ON fund_allocations(request_id);
`;

function openDatabase(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON;');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');

  const version = db.prepare('PRAGMA user_version').get().user_version;
  const hasTables = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'users'").get();
  if (hasTables && version < SCHEMA_VERSION) {
    throw new Error(
      `Il database in ${file} usa uno schema vecchio. Cancella la cartella dei dati (data/) e riesegui "npm run seed".`,
    );
  }
  db.exec(SCHEMA);
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  return db;
}

/** Runs fn inside a transaction, rolling back if it throws. */
function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

module.exports = { openDatabase, transaction };
