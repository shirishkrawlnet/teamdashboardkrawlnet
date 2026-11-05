// Saves data from any source (fake, CSV, later Jira) into SQLite.
//
// Every source returns the same shape:
//   { source, projects: [{ key, name }], members: [{ name, role, team }],
//     issues: [{ key, project, summary, type, priority, status, statusCategory,
//                assignee, created, updated, statusSince, estimateHours, loggedHours,
//                history: [{ at, from, to, author }], comments: [{ at, author, body }],
//                worklogs: [{ at, author, hours }], assignments: [{ at, from, to }] }] }
//
// Saving replaces every project in the data (old issues of that project are removed),
// so loading the same file twice is safe. Projects not in the data are left alone.

const CATEGORIES = new Set(["new", "indeterminate", "done"]);
const n = v => (v === undefined ? null : v);

// A problem with the data itself (shown to the person importing it)
class DataError extends Error {}

function check(data) {
  const keys = new Set(data.projects.map(p => p.key));
  const seen = new Set();
  for (const i of data.issues) {
    if (!keys.has(i.project)) throw new DataError(`${i.key}: project ${i.project} is not in the project list`);
    if (seen.has(i.key)) throw new DataError(`${i.key} appears twice`);
    seen.add(i.key);
    if (!CATEGORIES.has(i.statusCategory)) throw new DataError(`${i.key}: unknown status category "${i.statusCategory}"`);
    for (const f of ["created", "updated", "statusSince"]) {
      if (!Number.isFinite(i[f])) throw new DataError(`${i.key}: ${f} is not a valid date`);
    }
  }
}

// merge: keep the project's other tickets and only replace the tickets in `data`
// (the Jira sync fetches one person's tickets at a time). site: the Jira site of these projects.
function saveData(db, data, now = Date.now(), { merge = false, site = null } = {}) {
  check(data);
  const q = {
    delProject: db.prepare("DELETE FROM projects WHERE key = ?"),
    addProject: db.prepare(`INSERT INTO projects (key, name, source, loaded_at, site) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET name = excluded.name, source = excluded.source, loaded_at = excluded.loaded_at,
        site = COALESCE(excluded.site, site)`),
    // Fills in a person's role/team only where none is set yet, so an admin's edits are kept
    addMember: db.prepare(`INSERT INTO members (name, role, team) VALUES (?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET role = COALESCE(role, excluded.role), team = COALESCE(team, excluded.team)`),
    addIssue: db.prepare(`INSERT INTO issues (key, project_key, summary, type, priority, status, status_category,
      assignee, created, updated, status_since, estimate_hours, logged_hours, source)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    addChange: db.prepare("INSERT INTO status_changes (issue_key, at, from_status, to_status, author) VALUES (?, ?, ?, ?, ?)"),
    addAssignment: db.prepare("INSERT INTO assignments (issue_key, at, from_name, to_name) VALUES (?, ?, ?, ?)"),
    addComment: db.prepare("INSERT INTO comments (issue_key, at, author, body) VALUES (?, ?, ?, ?)"),
    addWorklog: db.prepare("INSERT INTO worklogs (issue_key, at, author, hours) VALUES (?, ?, ?, ?)"),
  };

  db.exec("BEGIN");
  try {
    // An issue may have moved from a project not in this data; drop any old copy first
    const delIssue = db.prepare("DELETE FROM issues WHERE key = ?");
    for (const p of data.projects) {
      if (!merge) q.delProject.run(p.key);
      q.addProject.run(p.key, p.name || p.key, data.source, now, site);
    }
    for (const m of data.members || []) q.addMember.run(m.name, n(m.role), n(m.team));
    for (const i of data.issues) {
      if (i.assignee) q.addMember.run(i.assignee, null, null);
      delIssue.run(i.key);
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
    pruneMembers(db);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// People who no longer have any ticket, now or earlier (e.g. after removing fake data), are
// dropped, unless a login is linked to them or an admin edited them
function pruneMembers(db) {
  db.prepare(`DELETE FROM members WHERE edited = 0
    AND name NOT IN (SELECT assignee FROM issues WHERE assignee IS NOT NULL)
    AND name NOT IN (SELECT to_name FROM assignments WHERE to_name IS NOT NULL)
    AND name NOT IN (SELECT from_name FROM assignments WHERE from_name IS NOT NULL)
    AND name NOT IN (SELECT member_name FROM users WHERE member_name IS NOT NULL)`).run();
}

// Removes projects and all their tickets, comments, work logs and history
function removeProjects(db, keys) {
  db.exec("BEGIN");
  try {
    const del = db.prepare("DELETE FROM projects WHERE key = ?");
    const removed = keys.reduce((a, k) => a + Number(del.run(k).changes), 0);
    pruneMembers(db);
    db.exec("COMMIT");
    return removed;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// What saving `data` would change, without saving anything (for the upload preview)
function previewData(db, data) {
  check(data);
  const existing = db.prepare("SELECT source, (SELECT COUNT(*) FROM issues WHERE project_key = ?) AS issues FROM projects WHERE key = ?");
  return data.projects.map(p => {
    const mine = data.issues.filter(i => i.project === p.key);
    const old = existing.get(p.key, p.key);
    return {
      key: p.key, name: p.name || p.key, tickets: mine.length,
      open: mine.filter(i => i.statusCategory !== "done").length,
      people: new Set(mine.map(i => i.assignee).filter(Boolean)).size,
      comments: mine.reduce((a, i) => a + (i.comments || []).length, 0),
      worklogs: mine.reduce((a, i) => a + (i.worklogs || []).length, 0),
      replaces: old ? { source: old.source, tickets: old.issues } : null,
    };
  });
}

// One row per project with counts, for checking what is loaded
function summary(db) {
  return db.prepare(`
    SELECT p.key, p.name, p.source, p.loaded_at AS loadedAt,
      (SELECT COUNT(*) FROM issues i WHERE i.project_key = p.key) AS issues,
      (SELECT COUNT(*) FROM issues i WHERE i.project_key = p.key AND i.status_category <> 'done') AS open,
      (SELECT COUNT(*) FROM comments c JOIN issues i ON i.key = c.issue_key WHERE i.project_key = p.key) AS comments,
      (SELECT COUNT(*) FROM worklogs w JOIN issues i ON i.key = w.issue_key WHERE i.project_key = p.key) AS worklogs,
      (SELECT COUNT(*) FROM status_changes s JOIN issues i ON i.key = s.issue_key WHERE i.project_key = p.key) AS changes
    FROM projects p ORDER BY p.key`).all();
}

module.exports = { saveData, summary, previewData, removeProjects, DataError };
