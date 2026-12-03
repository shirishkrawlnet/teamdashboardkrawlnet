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
// onlyRegistered (admin team view): the team is only people with a login on this dashboard and a
// Jira person linked; tickets assigned to anyone else are left out (unassigned ones stay).
async function getDashboard(repo, { now = Date.now(), days, onlyMember, onlyRegistered = false } = {}) {
  const settings = await getSettings(repo);
  days = days || settings.days;
  const cutoff = now - days * D;
  const mine = onlyMember !== undefined;
  const group = makeGrouper(await loadStatusMap(repo));
  const memberRows = await repo.memberRows();
  const hidden = new Set(mine ? [] : memberRows.filter(m => m.hidden).map(m => m.name));
  const myKeys = new Set(mine && onlyMember ? await workedOnKeys(repo, onlyMember) : []);
  const registered = onlyRegistered && !mine
    ? new Set((await repo.registeredPeople()).map(p => p.name))
    : null;
  const inTeam = name => !hidden.has(name) && (!registered || name == null || registered.has(name));

  const rows = (await repo.dashboardIssues(cutoff))
    .filter(r => mine ? myKeys.has(r.key) : inTeam(r.assignee));

  const byKey = new Map(rows.map(r => [r.key, {
    key: r.key, project: r.project_key, summary: r.summary, type: r.type, priority: r.priority,
    assignee: r.assignee, status: group(r.status, r.status_category), statusName: r.status,
    created: r.created, updated: r.updated, since: r.status_since,
    estimate: r.estimate_hours, logged: r.logged_hours, iterations: 0,
    // A CSV export has no status history, so rework is unknown for those tickets
    hasHistory: r.source !== "csv", comments: [],
  }]));

  const history = new Map();
  for (const h of await repo.allStatusChanges()) {
    if (!byKey.has(h.issue_key)) continue;
    if (!history.has(h.issue_key)) history.set(h.issue_key, []);
    history.get(h.issue_key).push({ from: h.from_status, to: h.to_status });
  }
  for (const [key, list] of history) byKey.get(key).iterations = countRework(list, group);
  for (const c of await repo.allComments()) {
    byKey.get(c.issue_key)?.comments.push({ author: c.author, text: c.body, at: c.at });
  }

  const tickets = [...byKey.values()];
  const inView = new Set(tickets.map(t => t.project));
  const projects = (await repo.projectRows())
    .filter(p => !mine || inView.has(p.key));
  const assignees = new Set(tickets.map(t => t.assignee).filter(Boolean));
  // Everyone with a ticket in view, plus known team members (who may have nothing open);
  // in the registered-only team view every registered user is listed, even with nothing open
  const members = memberRows
    .filter(m => mine ? m.name === onlyMember
      : inTeam(m.name) && (registered ? registered.has(m.name) : assignees.has(m.name) || m.team))
    .map(m => ({ id: m.name, name: m.name, role: m.role || "Member", team: m.team || "No team" }));

  return {
    now, days, statuses: GROUPS, projects, members, tickets,
    ...(registered ? { registered: registered.size } : {}),
    settings: { staleDays: settings.staleDays, wipLimit: settings.wipLimit },
    sources: [...new Set(projects.map(p => p.source))],
  };
}

module.exports = { getDashboard };
