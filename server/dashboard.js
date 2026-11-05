// Builds everything the dashboard page needs in one response.
const { GROUPS, loadStatusMap, makeGrouper, countRework } = require("./statuses");
const { getSettings } = require("./settings");
const { workedOnKeys } = require("./timeline");

const D = 24 * 3600e3;

// Tickets shown: every open ticket, plus tickets closed in the last `days` days
// (default: the Settings page value).
// onlyMember (a Jira assignee name) limits everything to the tickets that person worked on
// (same rule as the Timeline: assigned now or before, logged time, or changed the status);
// leave it undefined for the full team view (admins), which leaves out hidden people.
function getDashboard(db, { now = Date.now(), days, onlyMember } = {}) {
  const settings = getSettings(db);
  days = days || settings.days;
  const cutoff = now - days * D;
  const mine = onlyMember !== undefined;
  const group = makeGrouper(loadStatusMap(db));
  const hidden = new Set(mine ? [] : db.prepare("SELECT name FROM members WHERE hidden = 1").all().map(m => m.name));
  const myKeys = new Set(mine && onlyMember ? workedOnKeys(db, onlyMember) : []);

  const rows = db.prepare(`
    SELECT i.key, i.project_key, i.summary, i.type, i.priority, i.status, i.status_category, i.assignee,
           i.created, i.updated, i.status_since, i.estimate_hours, i.logged_hours, COALESCE(i.source, p.source) AS source
    FROM issues i JOIN projects p ON p.key = i.project_key
    WHERE (i.status_category <> 'done' OR i.status_since >= ? OR i.updated >= ?)
    ORDER BY i.key`).all(cutoff, cutoff)
    .filter(r => mine ? myKeys.has(r.key) : !hidden.has(r.assignee));

  const byKey = new Map(rows.map(r => [r.key, {
    key: r.key, project: r.project_key, summary: r.summary, type: r.type, priority: r.priority,
    assignee: r.assignee, status: group(r.status, r.status_category), statusName: r.status,
    created: r.created, updated: r.updated, since: r.status_since,
    estimate: r.estimate_hours, logged: r.logged_hours, iterations: 0,
    // A CSV export has no status history, so rework is unknown for those tickets
    hasHistory: r.source !== "csv", comments: [],
  }]));

  const history = new Map();
  for (const h of db.prepare("SELECT issue_key, at, from_status, to_status FROM status_changes ORDER BY at").all()) {
    if (!byKey.has(h.issue_key)) continue;
    if (!history.has(h.issue_key)) history.set(h.issue_key, []);
    history.get(h.issue_key).push({ from: h.from_status, to: h.to_status });
  }
  for (const [key, list] of history) byKey.get(key).iterations = countRework(list, group);
  for (const c of db.prepare("SELECT issue_key, at, author, body FROM comments ORDER BY at").all()) {
    byKey.get(c.issue_key)?.comments.push({ author: c.author, text: c.body, at: c.at });
  }

  const tickets = [...byKey.values()];
  const inView = new Set(tickets.map(t => t.project));
  const projects = db.prepare("SELECT key, name, source FROM projects ORDER BY key").all()
    .filter(p => !mine || inView.has(p.key));
  const assignees = new Set(tickets.map(t => t.assignee).filter(Boolean));
  // Everyone with a ticket in view, plus known team members (who may have nothing open)
  const members = db.prepare("SELECT name, role, team FROM members ORDER BY name").all()
    .filter(m => mine ? m.name === onlyMember : !hidden.has(m.name) && (assignees.has(m.name) || m.team))
    .map(m => ({ id: m.name, name: m.name, role: m.role || "Member", team: m.team || "No team" }));

  return {
    now, days, statuses: GROUPS, projects, members, tickets,
    settings: { staleDays: settings.staleDays, wipLimit: settings.wipLimit },
    sources: [...new Set(projects.map(p => p.source))],
  };
}

module.exports = { getDashboard };
