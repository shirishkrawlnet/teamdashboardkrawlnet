// SQLite implementation of the data layer ("repo").
//
// Every database question the app asks is a method here, so the rest of the code never writes SQL.
// All methods are async (they return Promises) even though SQLite is synchronous: the MongoDB
// version (step M3) is async, and callers must not care which one they talk to.
// Row shapes (snake_case) are the contract; server/repo/README in docs/MONGODB-DESIGN.md lists them.
const db = require("../db");

const n = v => (v === undefined ? null : v);

function createSqliteRepo(file) {
  const conn = db.open(file);

  // A transaction around a synchronous body (no await inside, so nothing else can interleave)
  const tx = fn => {
    conn.exec("BEGIN");
    try {
      const out = fn();
      conn.exec("COMMIT");
      return out;
    } catch (err) {
      conn.exec("ROLLBACK");
      throw err;
    }
  };

  // People who no longer have any ticket, now or earlier (e.g. after removing fake data), are
  // dropped, unless a login is linked to them or an admin edited them
  const pruneMembers = () => conn.prepare(`DELETE FROM members WHERE edited = 0
    AND name NOT IN (SELECT assignee FROM issues WHERE assignee IS NOT NULL)
    AND name NOT IN (SELECT to_name FROM assignments WHERE to_name IS NOT NULL)
    AND name NOT IN (SELECT from_name FROM assignments WHERE from_name IS NOT NULL)
    AND name NOT IN (SELECT member_name FROM users WHERE member_name IS NOT NULL)`).run();

  return {
    kind: "sqlite",
    // Tests only: direct access to the SQLite connection to look at stored rows
    raw: conn,
    ping: async () => db.ping(conn),
    close: async () => conn.close(),

    // ---- settings (key -> number, as text)
    settingRows: async () => conn.prepare("SELECT key, value FROM settings").all(),
    setSettings: async pairs => {
      const set = conn.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
      for (const [k, v] of pairs) set.run(k, String(v));
    },

    // ---- status overrides (the admin's choice of column per status name; names are case-insensitive)
    statusMapRows: async () => conn.prepare("SELECT name, group_id FROM status_map").all(),
    setStatusOverride: async (name, group) => {
      conn.prepare(`INSERT INTO status_map (name, group_id) VALUES (?, ?)
        ON CONFLICT(name) DO UPDATE SET group_id = excluded.group_id`).run(name, group);
    },
    clearStatusOverride: async name => { conn.prepare("DELETE FROM status_map WHERE name = ?").run(name); },
    // Every status name in tickets, with its Jira category and ticket count
    statusCounts: async () => conn.prepare(`SELECT status AS name, status_category AS category, COUNT(*) AS tickets
      FROM issues GROUP BY status, status_category ORDER BY tickets DESC`).all(),
    // Every status name that only appears in history
    historyStatusNames: async () => conn.prepare(`SELECT from_status AS name FROM status_changes WHERE from_status IS NOT NULL
      UNION SELECT to_status FROM status_changes`).all().map(r => r.name),

    // ---- members (people seen as Jira assignees)
    memberRows: async () => conn.prepare("SELECT name, role, team, hidden, edited FROM members ORDER BY name").all(),
    memberExists: async name => !!conn.prepare("SELECT 1 FROM members WHERE name = ?").get(name),
    // changes: any of role, team, hidden (0/1). Marks the person as edited by an admin.
    updateMember: async (name, changes) => {
      const set = ["edited = 1"], args = [];
      for (const col of ["role", "team", "hidden"]) if (changes[col] !== undefined) { set.push(`${col} = ?`); args.push(changes[col]); }
      conn.prepare(`UPDATE members SET ${set.join(", ")} WHERE name = ?`).run(...args, name);
    },
    // Settings page: members with their ticket counts and the logins linked to them
    adminMembers: async () => conn.prepare(`
      SELECT m.name, m.role, m.team, m.hidden, m.edited,
        (SELECT COUNT(*) FROM issues i WHERE i.assignee = m.name) AS tickets,
        (SELECT COUNT(*) FROM issues i WHERE i.assignee = m.name AND i.status_category <> 'done') AS open,
        (SELECT group_concat(u.email, ', ') FROM users u WHERE u.member_name = m.name) AS logins
      FROM members m ORDER BY m.hidden, m.name`).all(),
    // Admin's person pickers: only people with an active login that has a Jira person linked
    registeredPeople: async () => conn.prepare(`SELECT u.member_name AS name, MIN(m.role) AS role, MIN(m.team) AS team, MAX(COALESCE(m.hidden, 0)) AS hidden
      FROM users u LEFT JOIN members m ON m.name = u.member_name
      WHERE u.active = 1 AND u.member_name IS NOT NULL
      GROUP BY u.member_name ORDER BY hidden, u.member_name`).all(),

    // ---- users and sessions (rows include password_hash: only server/users.js may use them)
    userById: async id => conn.prepare("SELECT * FROM users WHERE id = ?").get(id) || null,
    userByEmail: async email => conn.prepare("SELECT * FROM users WHERE email = ?").get(email) || null,
    userRows: async () => conn.prepare("SELECT * FROM users ORDER BY role, name").all(),
    countActiveAdmins: async () => conn.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1").get().n,
    // user: { email, name, role, member_name, password_hash, created }; returns the new id
    insertUser: async u => Number(conn.prepare(`INSERT INTO users (email, name, role, member_name, password_hash, created)
      VALUES (?, ?, ?, ?, ?, ?)`).run(u.email, u.name, u.role, u.member_name, u.password_hash, u.created).lastInsertRowid),
    // fields: any of name, role, member_name, active (0/1), password_hash
    updateUser: async (id, fields) => {
      const cols = Object.keys(fields);
      if (cols.length) conn.prepare(`UPDATE users SET ${cols.map(c => `${c} = ?`).join(", ")} WHERE id = ?`).run(...cols.map(c => fields[c]), id);
    },
    setLastLogin: async (id, at) => { conn.prepare("UPDATE users SET last_login = ? WHERE id = ?").run(at, id); },
    // A login without a Jira person gets this one
    linkMemberIfMissing: async (userId, name) => {
      conn.prepare("UPDATE users SET member_name = ? WHERE id = ? AND member_name IS NULL").run(name, userId);
    },
    insertSession: async (hash, userId, created, expires) => {
      conn.prepare("INSERT INTO sessions (token_hash, user_id, created, expires) VALUES (?, ?, ?, ?)").run(hash, userId, created, expires);
    },
    deleteExpiredSessions: async now => { conn.prepare("DELETE FROM sessions WHERE expires < ?").run(now); },
    // The active user a session token hash belongs to (row of users), or null
    sessionUserRow: async (hash, now) => conn.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires > ? AND u.active = 1`).get(hash, now) || null,
    deleteSession: async hash => { conn.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hash); },
    deleteUserSessions: async userId => { conn.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId); },

    // ---- Jira connections (tokens per user; token_enc is already encrypted)
    connectionRows: async () => conn.prepare("SELECT * FROM jira_connections ORDER BY user_id, label").all(),
    connectionById: async id => conn.prepare("SELECT * FROM jira_connections WHERE id = ?").get(id) || null,
    connectionIds: async () => conn.prepare("SELECT id FROM jira_connections ORDER BY id").all().map(r => r.id),
    connectionSyncTimes: async () => conn.prepare("SELECT id, synced_at FROM jira_connections").all(),
    // Data page: every connection with its user's name and Jira person
    connectionsWithUser: async () => conn.prepare(`SELECT c.id, c.label, c.base_url AS site, c.projects, c.synced_at AS syncedAt,
        c.sync_ok AS ok, c.sync_message AS message, u.name AS user, u.member_name AS member
      FROM jira_connections c JOIN users u ON u.id = c.user_id ORDER BY u.name, c.label`).all(),
    // c: { user_id, label, base_url, email, token_enc, token_hint, projects, created }; returns the new id
    insertConnection: async c => Number(conn.prepare(`INSERT INTO jira_connections
      (user_id, label, base_url, email, token_enc, token_hint, projects, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(c.user_id, c.label, c.base_url, c.email, c.token_enc, c.token_hint, c.projects, c.created).lastInsertRowid),
    deleteConnection: async id => { conn.prepare("DELETE FROM jira_connections WHERE id = ?").run(id); },
    setConnectionTest: async (id, at, ok, message) => {
      conn.prepare("UPDATE jira_connections SET tested_at = ?, test_ok = ?, test_message = ? WHERE id = ?").run(at, ok ? 1 : 0, message, id);
    },
    markSynced: async (id, at, message) => {
      conn.prepare("UPDATE jira_connections SET synced_at = ?, sync_ok = 1, sync_message = ? WHERE id = ?").run(at, message, id);
    },
    markSyncFailed: async (id, message) => {
      conn.prepare("UPDATE jira_connections SET sync_ok = 0, sync_message = ? WHERE id = ?").run(message, id);
    },

    // ---- projects and tickets
    projectRows: async () => conn.prepare("SELECT key, name, source FROM projects ORDER BY key").all(),
    // One row per project with counts, for checking what is loaded
    projectSummary: async () => conn.prepare(`
      SELECT p.key, p.name, p.source, p.loaded_at AS loadedAt,
        (SELECT COUNT(*) FROM issues i WHERE i.project_key = p.key) AS issues,
        (SELECT COUNT(*) FROM issues i WHERE i.project_key = p.key AND i.status_category <> 'done') AS open,
        (SELECT COUNT(*) FROM comments c JOIN issues i ON i.key = c.issue_key WHERE i.project_key = p.key) AS comments,
        (SELECT COUNT(*) FROM worklogs w JOIN issues i ON i.key = w.issue_key WHERE i.project_key = p.key) AS worklogs,
        (SELECT COUNT(*) FROM status_changes s JOIN issues i ON i.key = s.issue_key WHERE i.project_key = p.key) AS changes
      FROM projects p ORDER BY p.key`).all(),
    // What a project already holds { source, issues } or null (upload preview)
    projectExisting: async key => conn.prepare(
      "SELECT source, (SELECT COUNT(*) FROM issues WHERE project_key = ?) AS issues FROM projects WHERE key = ?").get(key, key) || null,
    // True when the project key is already loaded from a different Jira site
    projectOnOtherSite: async (key, site) =>
      !!conn.prepare("SELECT 1 FROM projects WHERE key = ? AND site IS NOT NULL AND site <> ?").get(key, site),

    // Saves checked data (see server/store.js for the shape) in one transaction.
    // merge: keep the project's other tickets; site: the Jira site of these projects.
    saveData: async (data, now, { merge = false, site = null } = {}) => tx(() => {
      const q = {
        delProject: conn.prepare("DELETE FROM projects WHERE key = ?"),
        addProject: conn.prepare(`INSERT INTO projects (key, name, source, loaded_at, site) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET name = excluded.name, source = excluded.source, loaded_at = excluded.loaded_at,
            site = COALESCE(excluded.site, site)`),
        // Fills in a person's role/team only where none is set yet, so an admin's edits are kept
        addMember: conn.prepare(`INSERT INTO members (name, role, team) VALUES (?, ?, ?)
          ON CONFLICT(name) DO UPDATE SET role = COALESCE(role, excluded.role), team = COALESCE(team, excluded.team)`),
        delIssue: conn.prepare("DELETE FROM issues WHERE key = ?"),
        addIssue: conn.prepare(`INSERT INTO issues (key, project_key, summary, type, priority, status, status_category,
          assignee, created, updated, status_since, estimate_hours, logged_hours, source)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
        addChange: conn.prepare("INSERT INTO status_changes (issue_key, at, from_status, to_status, author) VALUES (?, ?, ?, ?, ?)"),
        addAssignment: conn.prepare("INSERT INTO assignments (issue_key, at, from_name, to_name) VALUES (?, ?, ?, ?)"),
        addComment: conn.prepare("INSERT INTO comments (issue_key, at, author, body) VALUES (?, ?, ?, ?)"),
        addWorklog: conn.prepare("INSERT INTO worklogs (issue_key, at, author, hours) VALUES (?, ?, ?, ?)"),
      };
      for (const p of data.projects) {
        if (!merge) q.delProject.run(p.key);
        q.addProject.run(p.key, p.name || p.key, data.source, now, site);
      }
      for (const m of data.members || []) q.addMember.run(m.name, n(m.role), n(m.team));
      for (const i of data.issues) {
        if (i.assignee) q.addMember.run(i.assignee, null, null);
        // An issue may have moved from a project not in this data; drop any old copy first
        q.delIssue.run(i.key);
        q.addIssue.run(i.key, i.project, i.summary, n(i.type), n(i.priority), i.status, i.statusCategory,
          n(i.assignee), i.created, i.updated, i.statusSince, n(i.estimateHours), i.loggedHours || 0, data.source);
        for (const h of i.history || []) q.addChange.run(i.key, h.at, n(h.from), h.to, n(h.author));
        for (const a of i.assignments || []) {
          q.addAssignment.run(i.key, a.at, n(a.from), n(a.to));
          // Earlier assignees are people too, even if they no longer have a ticket
          for (const name of [a.from, a.to]) if (name) q.addMember.run(name, null, null);
        }
        for (const c of i.comments || []) q.addComment.run(i.key, c.at, n(c.author), c.body);
        for (const w of i.worklogs || []) q.addWorklog.run(i.key, w.at, n(w.author), w.hours);
      }
      pruneMembers();
    }),

    // Removes projects and all their tickets, comments, work logs and history; returns how many existed
    removeProjects: async keys => tx(() => {
      const del = conn.prepare("DELETE FROM projects WHERE key = ?");
      const removed = keys.reduce((a, k) => a + Number(del.run(k).changes), 0);
      pruneMembers();
      return removed;
    }),

    // ---- reading tickets for the dashboard and the timeline
    // Open tickets, plus tickets closed or updated since cutoff
    dashboardIssues: async cutoff => conn.prepare(`
      SELECT i.key, i.project_key, i.summary, i.type, i.priority, i.status, i.status_category, i.assignee,
             i.created, i.updated, i.status_since, i.estimate_hours, i.logged_hours, COALESCE(i.source, p.source) AS source
      FROM issues i JOIN projects p ON p.key = i.project_key
      WHERE (i.status_category <> 'done' OR i.status_since >= ? OR i.updated >= ?)
      ORDER BY i.key`).all(cutoff, cutoff),
    allStatusChanges: async () => conn.prepare("SELECT issue_key, at, from_status, to_status FROM status_changes ORDER BY at").all(),
    allComments: async () => conn.prepare("SELECT issue_key, at, author, body FROM comments ORDER BY at").all(),

    // Keys of every ticket `member` worked on: assigned now or before, logged time, or changed the status
    workedOnKeys: async member => conn.prepare(`
      SELECT key FROM issues WHERE assignee = :m
      UNION SELECT issue_key FROM worklogs WHERE author = :m
      UNION SELECT issue_key FROM status_changes WHERE author = :m
      UNION SELECT issue_key FROM assignments WHERE to_name = :m OR from_name = :m`).all({ m: member }).map(r => r.key),

    // Everything about the given tickets, for the timeline (each list sorted by time)
    ticketDetails: async keys => {
      const marks = keys.map(() => "?").join(",");
      const list = sql => conn.prepare(sql.replace("(?)", `(${marks})`)).all(...keys);
      return {
        issues: conn.prepare(`SELECT i.*, COALESCE(i.source, p.source) AS src FROM issues i JOIN projects p ON p.key = i.project_key
          WHERE i.key IN (${marks})`).all(...keys),
        changes: list("SELECT issue_key, at, from_status, to_status, author FROM status_changes WHERE issue_key IN (?) ORDER BY at"),
        assigns: list("SELECT issue_key, at, from_name, to_name FROM assignments WHERE issue_key IN (?) ORDER BY at"),
        logs: list("SELECT issue_key, at, author, hours FROM worklogs WHERE issue_key IN (?) ORDER BY at"),
        notes: list("SELECT issue_key, at, author, body FROM comments WHERE issue_key IN (?) ORDER BY at"),
      };
    },
  };
}

module.exports = { createSqliteRepo };
