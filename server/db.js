// SQLite storage, built into Node (node:sqlite), so there is nothing to install.
// The whole database is one file, by default data/team-status.db.
const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");

// Times are stored as milliseconds since 1970 (like Date.now()).
// status_category is Jira's: new (to do), indeterminate (in progress) or done.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  key       TEXT PRIMARY KEY,
  name      TEXT NOT NULL,
  source    TEXT NOT NULL,
  loaded_at INTEGER
);
-- edited: an admin changed this person on the Settings page, so imports never overwrite
-- or remove them. hidden: not on the team; left out of the team dashboard.
CREATE TABLE IF NOT EXISTS members (
  name   TEXT PRIMARY KEY,
  role   TEXT,
  team   TEXT,
  hidden INTEGER NOT NULL DEFAULT 0,
  edited INTEGER NOT NULL DEFAULT 0
);
-- Admin's choice of dashboard column for a Jira status name (overrides the automatic guess)
CREATE TABLE IF NOT EXISTS status_map (
  name     TEXT PRIMARY KEY COLLATE NOCASE,
  group_id TEXT NOT NULL CHECK (group_id IN ('todo', 'progress', 'review', 'qa', 'blocked', 'done'))
);
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS issues (
  key             TEXT PRIMARY KEY,
  project_key     TEXT NOT NULL REFERENCES projects(key) ON DELETE CASCADE,
  summary         TEXT NOT NULL,
  type            TEXT,
  priority        TEXT,
  status          TEXT NOT NULL,
  status_category TEXT NOT NULL CHECK (status_category IN ('new', 'indeterminate', 'done')),
  assignee        TEXT,
  created         INTEGER NOT NULL,
  updated         INTEGER NOT NULL,
  status_since    INTEGER NOT NULL,
  estimate_hours  REAL,
  logged_hours    REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS issues_project ON issues(project_key);
CREATE INDEX IF NOT EXISTS issues_assignee ON issues(assignee);
CREATE TABLE IF NOT EXISTS status_changes (
  issue_key   TEXT NOT NULL REFERENCES issues(key) ON DELETE CASCADE,
  at          INTEGER NOT NULL,
  from_status TEXT,
  to_status   TEXT NOT NULL,
  author      TEXT
);
-- Who a ticket was assigned to over time (from_name/to_name null = unassigned).
-- Fake data and a future Jira sync have this; a CSV export does not.
CREATE TABLE IF NOT EXISTS assignments (
  issue_key TEXT NOT NULL REFERENCES issues(key) ON DELETE CASCADE,
  at        INTEGER NOT NULL,
  from_name TEXT,
  to_name   TEXT
);
CREATE INDEX IF NOT EXISTS assignments_issue ON assignments(issue_key);
CREATE TABLE IF NOT EXISTS comments (
  issue_key TEXT NOT NULL REFERENCES issues(key) ON DELETE CASCADE,
  at        INTEGER NOT NULL,
  author    TEXT,
  body      TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS worklogs (
  issue_key TEXT NOT NULL REFERENCES issues(key) ON DELETE CASCADE,
  at        INTEGER NOT NULL,
  author    TEXT,
  hours     REAL NOT NULL
);
-- Logins. role: admin sees everything; user sees only tickets assigned to member_name
-- (their name as a Jira assignee). Passwords are stored as scrypt hashes, never as text.
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin', 'user')),
  member_name   TEXT,
  password_hash TEXT NOT NULL,
  active        INTEGER NOT NULL DEFAULT 1,
  created       INTEGER NOT NULL,
  last_login    INTEGER
);
-- Jira API tokens per user (an admin adds them; a user can have several, e.g. per Jira site
-- or project). token_enc is AES-GCM encrypted with TOKEN_KEY from .env; token_hint is the
-- last 4 characters, only to tell tokens apart. Used READ-ONLY via server/jira/client.js.
CREATE TABLE IF NOT EXISTS jira_connections (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label        TEXT NOT NULL,
  base_url     TEXT NOT NULL,
  email        TEXT NOT NULL,
  token_enc    TEXT NOT NULL,
  token_hint   TEXT NOT NULL,
  projects     TEXT,
  created      INTEGER NOT NULL,
  tested_at    INTEGER,
  test_ok      INTEGER,
  test_message TEXT
);
-- Only a hash of the session token is stored, so a copied database cannot be used to log in
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created    INTEGER NOT NULL,
  expires    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS status_changes_issue ON status_changes(issue_key);
CREATE INDEX IF NOT EXISTS comments_issue ON comments(issue_key);
CREATE INDEX IF NOT EXISTS worklogs_issue ON worklogs(issue_key);
`;

function open(file) {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA foreign_keys = ON;");
  if (file !== ":memory:") db.exec("PRAGMA journal_mode = WAL;");
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

// Adds columns that newer versions need to a database made by an older version
function migrate(db) {
  const cols = db.prepare("PRAGMA table_info(projects)").all().map(c => c.name);
  if (!cols.includes("loaded_at")) db.exec("ALTER TABLE projects ADD COLUMN loaded_at INTEGER");
  // Jira sync (step 6d): which Jira site a project comes from
  if (!cols.includes("site")) db.exec("ALTER TABLE projects ADD COLUMN site TEXT");
  // Where each ticket came from (fake / csv / jira); a project can mix CSV and Jira tickets
  const issueCols = db.prepare("PRAGMA table_info(issues)").all().map(c => c.name);
  if (!issueCols.includes("source")) {
    db.exec("ALTER TABLE issues ADD COLUMN source TEXT");
    db.exec("UPDATE issues SET source = (SELECT source FROM projects p WHERE p.key = issues.project_key)");
  }
  const connCols = db.prepare("PRAGMA table_info(jira_connections)").all().map(c => c.name);
  for (const [col, type] of [["synced_at", "INTEGER"], ["sync_ok", "INTEGER"], ["sync_message", "TEXT"], ["sync_from", "INTEGER"]]) {
    if (!connCols.includes(col)) db.exec(`ALTER TABLE jira_connections ADD COLUMN ${col} ${type}`);
  }
  const memberCols = db.prepare("PRAGMA table_info(members)").all().map(c => c.name);
  if (!memberCols.includes("hidden")) db.exec("ALTER TABLE members ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0");
  if (!memberCols.includes("edited")) db.exec("ALTER TABLE members ADD COLUMN edited INTEGER NOT NULL DEFAULT 0");
}

function ping(db) {
  try {
    return db.prepare("SELECT 1 AS ok").get().ok === 1;
  } catch {
    return false;
  }
}

module.exports = { open, ping };
