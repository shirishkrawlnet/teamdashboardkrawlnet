// Copies the SQLite database (data/team-status.db, or DB_FILE) into MongoDB (MONGODB_URI, MONGODB_DB
// from .env), then compares the counts. The SQLite file is only read, never changed.
//
// Run with:  npm run migrate-to-mongo
//            npm run migrate-to-mongo -- --replace        (empty the MongoDB data first)
//            npm run migrate-to-mongo -- path/to/other.db
//
// What is copied: projects, people, status choices, settings, tickets (with their status changes,
// assignments, comments and work logs), logins and Jira tokens (tokens stay encrypted exactly as they
// are, so TOKEN_KEY in .env must stay the same). Login sessions are NOT copied: everyone logs in again.
const fs = require("fs");
const path = require("path");
const { loadConfig } = require("../server/config");
const sqlite = require("../server/db");
const { createMongoRepo } = require("../server/repo/mongodb");

const CHUNK = 500;
const n = v => (v === undefined ? null : v);
// Collections this script fills (the order does not matter)
const COLLECTIONS = ["projects", "members", "status_map", "settings", "issues", "users", "jira_connections", "counters"];

async function insertAll(collection, docs) {
  for (let i = 0; i < docs.length; i += CHUNK) await collection.insertMany(docs.slice(i, i + CHUNK));
}

// What is in SQLite (counts per table, as the app sees them)
function sqliteCounts(db) {
  const count = t => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  return Object.fromEntries(["projects", "members", "status_map", "settings", "issues", "status_changes", "assignments",
    "comments", "worklogs", "users", "jira_connections"].map(t => [t, count(t)]));
}

// The same counts from MongoDB
async function mongoCounts(mdb) {
  const sum = async field => (await mdb.collection("issues").aggregate([
    { $group: { _id: null, n: { $sum: { $size: { $ifNull: [`$${field}`, []] } } } } }]).toArray())[0]?.n ?? 0;
  const c = t => mdb.collection(t).countDocuments();
  return {
    projects: await c("projects"), members: await c("members"), status_map: await c("status_map"), settings: await c("settings"),
    issues: await c("issues"), status_changes: await sum("status_changes"), assignments: await sum("assignments"),
    comments: await sum("comments"), worklogs: await sum("worklogs"), users: await c("users"), jira_connections: await c("jira_connections"),
  };
}

// log: where messages go. Returns { counts: { table: [sqlite, mongo] }, ok }.
async function migrate({ sqliteFile, mongoUri, mongoDb, replace = false, log = console.log }) {
  if (!fs.existsSync(sqliteFile)) throw new Error(`SQLite file not found: ${sqliteFile}`);
  const src = sqlite.open(sqliteFile);
  const repo = await createMongoRepo({ uri: mongoUri, dbName: mongoDb });   // also creates the indexes
  const mdb = repo.raw;
  try {
    const used = [];
    for (const name of ["projects", "members", "issues", "users"]) if (await mdb.collection(name).countDocuments()) used.push(name);
    if (used.length && !replace) {
      throw new Error(`MongoDB database "${mongoDb}" already has data (${used.join(", ")}). Nothing was copied.\n` +
        "If you really want to replace it with the SQLite data, run again with --replace.");
    }
    if (used.length) {
      log(`Emptying the MongoDB data first (--replace)`);
      for (const name of [...COLLECTIONS, "sessions"]) await mdb.collection(name).deleteMany({});
    }

    const all = sql => src.prepare(sql).all().map(r => ({ ...r }));
    const rowid = t => all(`SELECT * FROM ${t} ORDER BY rowid`);
    const group = rows => {
      const by = new Map();
      for (const { issue_key, ...rest } of rows) by.set(issue_key, [...(by.get(issue_key) || []), rest]);
      return by;
    };

    await insertAll(mdb.collection("projects"), all("SELECT * FROM projects ORDER BY key")
      .map(p => ({ key: p.key, name: p.name, source: p.source, loaded_at: n(p.loaded_at), site: n(p.site) })));
    await insertAll(mdb.collection("members"), all("SELECT * FROM members ORDER BY name")
      .map(m => ({ name: m.name, role: n(m.role), team: n(m.team), hidden: m.hidden ?? 0, edited: m.edited ?? 0 })));
    await insertAll(mdb.collection("status_map"), all("SELECT * FROM status_map")
      .map(s => ({ _id: s.name.toLowerCase(), name: s.name, group_id: s.group_id })));
    await insertAll(mdb.collection("settings"), all("SELECT * FROM settings").map(s => ({ _id: s.key, value: s.value })));

    // Tickets: one document each, with the four child tables embedded (in their original order)
    const changes = group(rowid("status_changes")), assigns = group(rowid("assignments"));
    const notes = group(rowid("comments")), logs = group(rowid("worklogs"));
    await insertAll(mdb.collection("issues"), all("SELECT * FROM issues ORDER BY key").map(i => ({
      key: i.key, project_key: i.project_key, summary: i.summary, type: n(i.type), priority: n(i.priority), status: i.status,
      status_category: i.status_category, assignee: n(i.assignee), created: i.created, updated: i.updated,
      status_since: i.status_since, estimate_hours: n(i.estimate_hours), logged_hours: i.logged_hours ?? 0, source: n(i.source),
      status_changes: (changes.get(i.key) || []).map(h => ({ at: h.at, from_status: n(h.from_status), to_status: h.to_status, author: n(h.author) })),
      assignments: (assigns.get(i.key) || []).map(a => ({ at: a.at, from_name: n(a.from_name), to_name: n(a.to_name) })),
      comments: (notes.get(i.key) || []).map(x => ({ at: x.at, author: n(x.author), body: x.body })),
      worklogs: (logs.get(i.key) || []).map(w => ({ at: w.at, author: n(w.author), hours: w.hours })),
    })));

    const users = all("SELECT * FROM users ORDER BY id");
    await insertAll(mdb.collection("users"), users.map(u => ({ id: u.id, email: u.email, name: u.name, role: u.role,
      member_name: n(u.member_name), password_hash: u.password_hash, active: u.active ?? 1, created: u.created, last_login: n(u.last_login) })));
    const conns = all("SELECT * FROM jira_connections ORDER BY id");
    await insertAll(mdb.collection("jira_connections"), conns.map(x => ({ id: x.id, user_id: x.user_id, label: x.label, base_url: x.base_url,
      email: x.email, token_enc: x.token_enc, token_hint: x.token_hint, projects: n(x.projects), created: x.created,
      tested_at: n(x.tested_at), test_ok: n(x.test_ok), test_message: n(x.test_message),
      synced_at: n(x.synced_at), sync_ok: n(x.sync_ok), sync_message: n(x.sync_message), sync_from: n(x.sync_from) })));
    // The next new user / token gets a number after the highest copied one
    const counters = [["users", users], ["jira_connections", conns]].filter(([, rows]) => rows.length)
      .map(([_id, rows]) => ({ _id, seq: Math.max(...rows.map(r => r.id)) }));
    if (counters.length) await insertAll(mdb.collection("counters"), counters);

    // Compare
    const from = sqliteCounts(src), to = await mongoCounts(mdb);
    const counts = Object.fromEntries(Object.keys(from).map(t => [t, [from[t], to[t]]]));
    const ok = Object.values(counts).every(([a, b]) => a === b);
    return { counts, ok };
  } finally {
    await repo.close();
    src.close();
  }
}

function printCounts({ counts, ok }, log = console.log) {
  const width = Math.max(...Object.keys(counts).map(k => k.length));
  log(`\n${"TABLE".padEnd(width)}  SQLITE  MONGODB`);
  for (const [t, [a, b]] of Object.entries(counts)) log(`${t.padEnd(width)}  ${String(a).padEnd(6)}  ${String(b).padEnd(7)}${a === b ? "" : "  <-- DIFFERENT"}`);
  log(ok ? "\nAll counts match.\n" : "\nSOME COUNTS DO NOT MATCH. Do not switch to MongoDB yet.\n");
}

async function main() {
  const args = process.argv.slice(2);
  const replace = args.includes("--replace");
  const file = args.find(a => !a.startsWith("--"));
  const config = loadConfig();
  if (!config.mongoUri) throw new Error("Set MONGODB_URI (and MONGODB_DB) in .env first, for example MONGODB_URI=mongodb://user:password@host:27017");
  const sqliteFile = file ? path.resolve(file) : config.dbFile;
  if (sqliteFile === ":memory:") throw new Error("DB_FILE is :memory:, so there is nothing to copy");
  console.log(`\nCopying ${sqliteFile}\n   into MongoDB database "${config.mongoDb}"`);
  const result = await migrate({ sqliteFile, mongoUri: config.mongoUri, mongoDb: config.mongoDb, replace });
  printCounts(result);
  if (!result.ok) process.exit(1);
}

if (require.main === module) main().catch(err => { console.error(`\n${err.message}\n`); process.exit(1); });

module.exports = { migrate, printCounts };
