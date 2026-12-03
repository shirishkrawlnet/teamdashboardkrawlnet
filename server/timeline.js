// The "Timeline" tab: every ticket one person worked on, now or before, drawn as bars over time.
//
// A person worked on a ticket if any of these is true:
//   1. they logged time on it               (work logs: CSV and fake data)
//   2. they changed its status              (status history: fake data, later Jira)
//   3. it was assigned to them at any time  (assignment history: fake data, later Jira;
//                                            a CSV only knows the current assignee)
// A comment alone does not count.
const { GROUPS, loadStatusMap, makeGrouper, countRework } = require("./statuses");

const D = 24 * 3600e3;

// Keys of every ticket `member` worked on (the rule above). Also used by the Overview tab.
const workedOnKeys = (repo, member) => repo.workedOnKeys(member);

async function getTimeline(repo, member, { now = Date.now(), days = 30 } = {}) {
  const from = now - days * D;
  const group = makeGrouper(await loadStatusMap(repo));
  if (!member) return { member: null, now, from, days, statuses: GROUPS, tickets: [] };

  const keys = await repo.workedOnKeys(member);
  if (!keys.length) return { member, now, from, days, statuses: GROUPS, tickets: [] };

  // Everything about those tickets, grouped by ticket key
  const detail = await repo.ticketDetails(keys);
  const rowsOf = rows => {
    const map = new Map(keys.map(k => [k, []]));
    for (const r of rows) map.get(r.issue_key).push(r);
    return map;
  };
  const issues = detail.issues;
  const changes = rowsOf(detail.changes), assigns = rowsOf(detail.assigns), logs = rowsOf(detail.logs), notes = rowsOf(detail.notes);

  const tickets = issues.map(i => {
    const done = i.status_category === "done";
    const end = done ? Math.max(i.status_since, i.created) : now;
    const hist = changes.get(i.key), asg = assigns.get(i.key);

    // Status over time. Without history only the current status is known (from statusSince).
    const statusBars = [];
    if (hist.length) {
      let start = i.created, name = hist[0].from_status || "To Do";
      for (const h of hist) {
        statusBars.push({ start, end: h.at, name, group: group(name) });
        start = h.at; name = h.to_status;
      }
      statusBars.push({ start, end, name: i.status, group: group(i.status, i.status_category) });
    } else {
      statusBars.push({ start: Math.min(i.status_since, end), end, name: i.status, group: group(i.status, i.status_category) });
    }

    // When the ticket was this person's. Without assignment history: the current assignee
    // is assumed to have had it from creation (marked as a guess).
    const mine = [];
    let guessed = false;
    if (asg.length) {
      asg.forEach((a, n) => {
        if (a.to_name === member) mine.push({ start: a.at, end: asg[n + 1]?.at ?? end });
      });
    } else if (i.assignee === member) {
      mine.push({ start: i.created, end });
      guessed = true;
    }

    const myLogs = logs.get(i.key).filter(w => w.author === member).map(w => ({ at: w.at, hours: w.hours }));
    const myMoves = hist.filter(h => h.author === member).map(h => ({ at: h.at, from: h.from_status, to: h.to_status }));
    const handovers = asg.map(a => ({ at: a.at, from: a.from_name, to: a.to_name }));
    const lastActivity = Math.max(...mine.map(m => m.end), ...myLogs.map(w => w.at), ...myMoves.map(m => m.at), i.created);

    return {
      // Same fields as the Overview tab's tickets, so the ticket detail window works for both
      key: i.key, project: i.project_key, summary: i.summary, type: i.type, priority: i.priority,
      assignee: i.assignee, status: group(i.status, i.status_category), statusName: i.status,
      created: i.created, updated: i.updated, since: i.status_since,
      estimate: i.estimate_hours, logged: i.logged_hours,
      iterations: countRework(hist.map(h => ({ from: h.from_status, to: h.to_status })), group),
      hasHistory: i.src !== "csv",
      comments: notes.get(i.key).map(c => ({ author: c.author, text: c.body, at: c.at })),
      // Timeline only
      end, done, statusBars, mine, guessed, myLogs, myMoves, handovers, lastActivity,
      myHours: myLogs.reduce((a, w) => a + w.hours, 0),
      isMineNow: i.assignee === member,
    };
  })
    // Only tickets with something in the chosen period
    .filter(t => t.end >= from || t.lastActivity >= from)
    .sort((a, b) => (a.done - b.done) || (b.lastActivity - a.lastActivity));

  return { member, now, from, days, statuses: GROUPS, tickets };
}

// Admin's person picker: everyone with tickets now or before, hidden people last
// Admin's person pickers ("View as", Timeline): only people registered on this dashboard,
// i.e. an active login with a Jira person linked on the Users page
async function timelinePeople(repo) {
  return (await repo.registeredPeople())
    .map(m => ({ name: m.name, team: m.team || "No team", role: m.role || "Member", hidden: !!m.hidden }));
}

module.exports = { getTimeline, timelinePeople, workedOnKeys };
