// Read-only Jira sync (step 6d). For every saved Jira token (Users page), fetch the tickets that
// token's person worked on, with their full history, comments and work logs, and save them.
//
// "Worked on" in Jira terms (same rule as the Timeline tab; a comment alone does not count):
//   assigned to them now or before, they logged time, or they changed the status.
// The first sync goes back `syncDays` days; later syncs fetch only tickets updated since the last one.
// All Jira access goes through the read-only client (GET + search only).
const { createJiraClient } = require("./client");
const { decrypt } = require("../secret");
const { saveData } = require("../store");
const { getSettings } = require("../settings");
const { groupFor } = require("../statuses");

const FIELDS = ["summary", "issuetype", "priority", "status", "assignee", "project", "created", "updated",
  "statuscategorychangedate", "timeoriginalestimate", "timespent", "comment", "worklog"];
const WHO = "(assignee = currentUser() OR assignee WAS currentUser() OR worklogAuthor = currentUser() OR status CHANGED BY currentUser())";
const CATEGORIES = new Set(["new", "indeterminate", "done"]);

class SyncBusy extends Error {}

// Jira sends "2026-10-28T15:04:05.123+0530"; JavaScript wants "+05:30"
const when = s => (s ? Date.parse(String(s).replace(/([+-]\d{2})(\d{2})$/, "$1:$2")) : NaN);

// Comments in API v3 are "Atlassian Document Format" (a tree); keep the plain text
function adfText(node) {
  if (!node) return "";
  if (typeof node === "string") return node;
  if (node.type === "text") return node.text || "";
  if (node.type === "hardBreak") return "\n";
  if (node.type === "mention") return node.attrs?.text || "@someone";
  if (node.type === "emoji") return node.attrs?.text || node.attrs?.shortName || "";
  if (node.type === "inlineCard" || node.type === "blockCard") return node.attrs?.url || "";
  const inner = (node.content || []).map(adfText).join("");
  return ["paragraph", "heading", "listItem", "codeBlock", "blockquote", "panel"].includes(node.type) ? inner + "\n" : inner;
}

// One Jira issue (with changelog) -> the app's issue shape (see server/store.js)
function toIssue(raw, { histories, comments, worklogs }) {
  const f = raw.fields;
  const created = when(f.created);
  const assignee = f.assignee?.displayName || null;
  const history = [], assignments = [];
  for (const h of [...histories].sort((a, b) => when(a.created) - when(b.created))) {
    for (const item of h.items || []) {
      if (item.field === "status") history.push({ at: when(h.created), from: item.fromString || null, to: item.toString, author: h.author?.displayName || null });
      if (item.field === "assignee") assignments.push({ at: when(h.created), from: item.fromString || null, to: item.toString || null });
    }
  }
  // Who had it from the start: the first change's "from", or (never reassigned) the current assignee
  const first = assignments.length ? assignments[0].from : assignee;
  if (first) assignments.unshift({ at: created, from: null, to: first });

  let category = f.status?.statusCategory?.key;
  if (!CATEGORIES.has(category)) category = { done: "done", todo: "new" }[groupFor(f.status?.name)] || "indeterminate";
  const lastMove = history.length ? history[history.length - 1].at : NaN;
  return {
    key: raw.key, project: f.project.key, summary: f.summary || "(no summary)",
    type: f.issuetype?.name || null, priority: f.priority?.name || null,
    status: f.status?.name || "Unknown", statusCategory: category, assignee,
    created, updated: when(f.updated) || created,
    statusSince: Number.isFinite(lastMove) ? lastMove : when(f.statuscategorychangedate) || created,
    estimateHours: f.timeoriginalestimate ? f.timeoriginalestimate / 3600 : null,
    loggedHours: (f.timespent || 0) / 3600,
    history, assignments,
    comments: comments.map(c => ({ at: when(c.created), author: c.author?.displayName || null, body: adfText(c.body).trim() || "(empty comment)" })),
    worklogs: worklogs.map(w => ({ at: when(w.started), author: w.author?.displayName || null, hours: (w.timeSpentSeconds || 0) / 3600 })),
  };
}

async function syncConnection(db, c, { tokenKey, jiraFetch, full = false, now = Date.now() }) {
  const jira = createJiraClient({ baseUrl: c.base_url, email: c.email, apiToken: decrypt(c.token_enc, tokenKey),
    ...(jiraFetch ? { fetchImpl: jiraFetch } : {}) });
  const me = await jira.get("/rest/api/3/myself");

  const { syncDays } = getSettings(db);
  // Since the last good sync (+10 minutes overlap, so nothing slips between two runs)
  const period = !full && c.synced_at ? `updated >= -${Math.ceil((now - c.synced_at) / 60e3) + 10}m` : `updated >= -${syncDays}d`;
  const projects = c.projects ? ` AND project in (${c.projects})` : "";
  const found = await jira.searchAll({ jql: `${WHO} AND ${period}${projects} ORDER BY updated DESC`, fields: FIELDS, expand: "changelog" });

  // A project key already loaded from another Jira site is skipped, so two sites never mix
  const otherSite = db.prepare("SELECT site FROM projects WHERE key = ? AND site IS NOT NULL AND site <> ?");
  const skipped = new Set(), issues = [], projectsSeen = new Map();
  for (const raw of found) {
    const p = raw.fields.project;
    if (otherSite.get(p.key, c.base_url)) { skipped.add(p.key); continue; }
    // The search returns only the first part of long histories, comments and work logs
    const cl = raw.changelog || {}, fc = raw.fields.comment || {}, fw = raw.fields.worklog || {};
    const histories = (cl.total ?? 0) > (cl.histories || []).length
      ? await jira.getAllPages(`/rest/api/3/issue/${raw.key}/changelog`, {}, "values") : cl.histories || [];
    const comments = (fc.total ?? 0) > (fc.comments || []).length
      ? await jira.getAllPages(`/rest/api/3/issue/${raw.key}/comment`, {}, "comments") : fc.comments || [];
    const worklogs = (fw.total ?? 0) > (fw.worklogs || []).length
      ? await jira.getAllPages(`/rest/api/3/issue/${raw.key}/worklog`, {}, "worklogs") : fw.worklogs || [];
    issues.push(toIssue(raw, { histories, comments, worklogs }));
    projectsSeen.set(p.key, { key: p.key, name: p.name || p.key });
  }

  if (issues.length) saveData(db, { source: "jira", projects: [...projectsSeen.values()], issues }, now, { merge: true, site: c.base_url });
  // A login without a Jira person gets the token's Jira name, so they see their tickets right away
  db.prepare("UPDATE users SET member_name = ? WHERE id = ? AND member_name IS NULL").run(me.displayName || null, c.user_id);

  return `${issues.length} ticket${issues.length === 1 ? "" : "s"} updated` + (full || !c.synced_at ? ` (last ${syncDays} days)` : "") +
    (skipped.size ? `; skipped ${[...skipped].join(", ")} (same key already loaded from another Jira site)` : "");
}

// Runs syncs one at a time, by hand (Data page) or on a timer (Settings: "Jira sync every")
function createSyncer(conn, { tokenKey = null, jiraFetch, log = console.log } = {}) {
  let running = false;
  const lastTry = new Map();

  async function run(ids, { full = false } = {}) {
    if (running) throw new SyncBusy("A Jira sync is already running. Try again in a moment.");
    running = true;
    const results = [];
    try {
      for (const id of ids) {
        const c = conn.prepare("SELECT * FROM jira_connections WHERE id = ?").get(id);
        if (!c) continue;
        const started = Date.now();
        lastTry.set(id, started);
        try {
          const message = await syncConnection(conn, c, { tokenKey, jiraFetch, full, now: started });
          conn.prepare("UPDATE jira_connections SET synced_at = ?, sync_ok = 1, sync_message = ? WHERE id = ?").run(started, message, id);
          results.push({ id, ok: true, message });
        } catch (err) {
          const message = `Failed: ${err.message}`;
          conn.prepare("UPDATE jira_connections SET sync_ok = 0, sync_message = ? WHERE id = ?").run(message, id);
          results.push({ id, ok: false, message });
        }
        log(`${new Date().toISOString()} Jira sync "${c.label}" (user #${c.user_id}): ${results.at(-1).message}`);
      }
    } finally {
      running = false;
    }
    return results;
  }

  const allIds = () => conn.prepare("SELECT id FROM jira_connections ORDER BY id").all().map(r => r.id);
  let timer = null;

  return {
    isRunning: () => running,
    syncAll: opts => run(allIds(), opts),
    syncOne: (id, opts) => run([id], opts),
    // Checks every minute which tokens are due, per the Settings page
    start() {
      if (timer || !tokenKey) return;
      timer = setInterval(() => {
        const { syncMinutes } = getSettings(conn);
        if (!syncMinutes || running) return;
        const due = conn.prepare("SELECT id, synced_at FROM jira_connections").all()
          .filter(c => Date.now() - Math.max(c.synced_at || 0, lastTry.get(c.id) || 0) >= syncMinutes * 60e3).map(c => c.id);
        if (due.length) run(due).catch(err => log(`Jira sync error: ${err.message}`));
      }, 60e3);
      timer.unref();
    },
    stop() { clearInterval(timer); timer = null; },
  };
}

module.exports = { createSyncer, syncConnection, toIssue, adfText, SyncBusy };
