const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openRepo } = require("../server/repo");
const users = require("../server/users");
const { encrypt, newKey, parseKey } = require("../server/secret");
const { saveData } = require("../server/store");
const { createSyncer, adfText } = require("../server/jira/sync");
const { getTimeline } = require("../server/timeline");
const { getDashboard } = require("../server/dashboard");
const { createApp } = require("../server/index");

const KEY = parseKey(newKey());
const SITE = "https://zyte.atlassian.net";
const NOW = Date.now();
const iso = ms => new Date(ms).toISOString().replace("Z", "+0000");
const D = 24 * 3600e3;
const person = name => ({ displayName: name, accountId: name.toLowerCase().replace(/ /g, "-") });
const adf = text => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

// PROF-1: Shirish had it, moved it to QA, then it went to Neha. The search returns only one of
// its two work logs (total 2), so the sync must fetch the rest.
const ISSUE = {
  key: "PROF-1",
  fields: {
    summary: "Categories", issuetype: { name: "Task" }, priority: { name: "High" },
    status: { name: "QA Passed", statusCategory: { key: "indeterminate" } },
    assignee: person("Neha Rao"), project: { key: "PROF", name: "Prof" },
    created: iso(NOW - 10 * D), updated: iso(NOW - D), statuscategorychangedate: iso(NOW - 9 * D),
    timeoriginalestimate: 8 * 3600, timespent: 5 * 3600,
    comment: { total: 1, comments: [{ author: person("Neha Rao"), created: iso(NOW - 2 * D), body: adf("Looks good") }] },
    worklog: { total: 2, worklogs: [{ author: person("Shirish Mandhare"), started: iso(NOW - 8 * D), timeSpentSeconds: 3 * 3600 }] },
  },
  changelog: { total: 3, histories: [
    { created: iso(NOW - 9 * D), author: person("Shirish Mandhare"), items: [{ field: "status", fromString: "To Do", toString: "In Progress" }] },
    { created: iso(NOW - 5 * D), author: person("Shirish Mandhare"), items: [
      { field: "status", fromString: "In Progress", toString: "In QA" },
      { field: "assignee", fromString: "Shirish Mandhare", toString: "Neha Rao" }] },
    { created: iso(NOW - 2 * D), author: person("Neha Rao"), items: [{ field: "status", fromString: "In QA", toString: "QA Passed" }] },
  ] },
};

function fakeJira() {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    const u = new URL(url);
    calls.push({ method: opts.method, path: u.pathname, body: opts.body ? JSON.parse(opts.body) : null });
    const json = body => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    if (u.pathname === "/rest/api/3/myself") return json(person("Shirish Mandhare"));
    if (u.pathname === "/rest/api/3/search/jql") return json({ issues: [ISSUE], isLast: true });
    if (u.pathname === "/rest/api/3/issue/PROF-1/worklog") return json({ total: 2, isLast: true, worklogs: [
      ...ISSUE.fields.worklog.worklogs, { author: person("Neha Rao"), started: iso(NOW - 3 * D), timeSpentSeconds: 2 * 3600 }] });
    return new Response("{}", { status: 404 });
  };
  return { calls, fetchImpl };
}

async function setup({ projects = null } = {}) {
  const conn = await openRepo({ dbFile: ":memory:" });
  const u = await users.createUser(conn, { email: "sakshi@x.com", name: "Sakshi", role: "user", password: "correct horse battery" });
  conn.raw.prepare(`INSERT INTO jira_connections (user_id, label, base_url, email, token_enc, token_hint, projects, created)
    VALUES (?, 'zyte jira', ?, 'me@zyte.com', ?, 'abcd', ?, ?)`).run(u.id, SITE, encrypt("ATATT-token-abcd", KEY), projects, NOW);
  return { conn, user: u };
}

test("ADF comments become plain text", async () => {
  assert.equal(adfText({ type: "doc", content: [
    { type: "paragraph", content: [{ type: "text", text: "Hi " }, { type: "mention", attrs: { text: "@Neha" } }] },
    { type: "paragraph", content: [{ type: "text", text: "line 2" }, { type: "hardBreak" }, { type: "text", text: "line 3" }] }] }).trim(),
  "Hi @Neha\nline 2\nline 3");
});

test("sync saves tickets with real status and assignment history, and only reads from Jira", async () => {
  const { conn, user } = await setup({ projects: "PROF" });
  const jira = fakeJira();
  const [r] = await createSyncer(conn, { tokenKey: KEY, jiraFetch: jira.fetchImpl, log: () => {} }).syncAll();
  assert.equal(r.ok, true, r.message);
  assert.match(r.message, /1 ticket updated \(last 90 days\)/);

  // Read-only: GETs plus the one search POST
  assert.ok(jira.calls.every(c => c.method === "GET" || c.path === "/rest/api/3/search/jql"));
  const search = jira.calls.find(c => c.path === "/rest/api/3/search/jql").body;
  assert.match(search.jql, /assignee WAS currentUser\(\)/);
  assert.match(search.jql, /worklogAuthor = currentUser\(\)/);
  assert.match(search.jql, /status CHANGED BY currentUser\(\)/);
  assert.match(search.jql, /updated >= -90d AND project in \(PROF\)/);
  assert.equal(search.expand, "changelog");
  assert.ok(jira.calls.some(c => c.path === "/rest/api/3/issue/PROF-1/worklog"), "fetched the missing work log");

  const issue = conn.raw.prepare("SELECT * FROM issues WHERE key = 'PROF-1'").get();
  assert.deepEqual([issue.source, issue.assignee, issue.logged_hours, issue.estimate_hours], ["jira", "Neha Rao", 5, 8]);
  assert.equal(conn.raw.prepare("SELECT site FROM projects WHERE key = 'PROF'").get().site, SITE);
  assert.deepEqual(conn.raw.prepare("SELECT from_name, to_name FROM assignments ORDER BY at").all().map(a => [a.from_name, a.to_name]),
    [[null, "Shirish Mandhare"], ["Shirish Mandhare", "Neha Rao"]]);
  assert.equal(conn.raw.prepare("SELECT COUNT(*) AS n FROM status_changes").get().n, 3);
  assert.equal(conn.raw.prepare("SELECT body FROM comments").get().body, "Looks good");
  assert.equal(conn.raw.prepare("SELECT COUNT(*) AS n FROM worklogs").get().n, 2);

  // The login had no Jira person: it gets the token's Jira name
  assert.equal((await users.getUser(conn, user.id)).member, "Shirish Mandhare");

  // Timeline: the ticket is Neha's now, but still on Shirish's timeline with real history
  const t = (await getTimeline(conn, "Shirish Mandhare", { days: 30 })).tickets[0];
  assert.deepEqual([t.key, t.isMineNow, t.guessed, t.hasHistory, t.myHours, t.myMoves.length], ["PROF-1", false, false, true, 3, 2]);
  assert.equal(t.mine.length, 1);
  // Overview: Neha's ticket, with history so rework is known
  assert.equal((await getDashboard(conn, { onlyMember: "Neha Rao" })).tickets[0].hasHistory, true);
});

test("the next sync only asks for what changed since the last one", async () => {
  const { conn } = await setup();
  const jira = fakeJira();
  const syncer = createSyncer(conn, { tokenKey: KEY, jiraFetch: jira.fetchImpl, log: () => {} });
  await syncer.syncAll();
  await syncer.syncAll();
  const searches = jira.calls.filter(c => c.path === "/rest/api/3/search/jql").map(c => c.body.jql);
  assert.match(searches[0], /updated >= -90d/);
  assert.match(searches[1], /updated >= -1\dm/, "about 10 minutes back, not 90 days");
  assert.ok(!/project in/.test(searches[0]), "no project filter when none was set");
  await syncer.syncAll({ full: true });
  assert.match(jira.calls.filter(c => c.path === "/rest/api/3/search/jql").at(-1).body.jql, /updated >= -90d/);
  assert.equal(conn.raw.prepare("SELECT COUNT(*) AS n FROM issues").get().n, 1, "re-syncing does not duplicate");
});

test("Jira tickets are merged into a project: other tickets (e.g. from a CSV) stay", async () => {
  const { conn } = await setup();
  const t = NOW - 20 * D;
  await saveData(conn, { source: "csv", projects: [{ key: "PROF" }], issues: [
    { key: "PROF-9", project: "PROF", summary: "From CSV", status: "To Do", statusCategory: "new", created: t, updated: t, statusSince: t }] });
  await createSyncer(conn, { tokenKey: KEY, jiraFetch: fakeJira().fetchImpl, log: () => {} }).syncAll();
  assert.deepEqual(conn.raw.prepare("SELECT key, source FROM issues ORDER BY key").all().map(r => [r.key, r.source]),
    [["PROF-1", "jira"], ["PROF-9", "csv"]]);
});

test("a project key already loaded from another Jira site is skipped, not mixed", async () => {
  const { conn } = await setup();
  conn.raw.prepare("INSERT INTO projects (key, name, source, site) VALUES ('PROF', 'Other Prof', 'jira', 'https://other.atlassian.net')").run();
  const [r] = await createSyncer(conn, { tokenKey: KEY, jiraFetch: fakeJira().fetchImpl, log: () => {} }).syncAll();
  assert.match(r.message, /0 tickets updated.*skipped PROF \(same key already loaded from another Jira site\)/);
  assert.equal(conn.raw.prepare("SELECT COUNT(*) AS n FROM issues").get().n, 0);
});

test("a failing token is reported and does not stop the others", async () => {
  const { conn, user } = await setup();
  conn.raw.prepare(`INSERT INTO jira_connections (user_id, label, base_url, email, token_enc, token_hint, created)
    VALUES (?, 'broken', 'https://broken.atlassian.net', 'x@y.com', ?, 'zzzz', ?)`).run(user.id, encrypt("ATATT-bad-zzzz", KEY), NOW);
  const { fetchImpl } = fakeJira();
  const jiraFetch = (url, opts) => String(url).includes("broken")
    ? Promise.resolve(new Response("{}", { status: 401 })) : fetchImpl(url, opts);
  const results = await createSyncer(conn, { tokenKey: KEY, jiraFetch, log: () => {} }).syncAll();
  assert.deepEqual(results.map(r => r.ok), [true, false]);
  assert.match(results[1].message, /rejected the login/);
  assert.equal(conn.raw.prepare("SELECT sync_ok FROM jira_connections WHERE label = 'broken'").get().sync_ok, 0);
});

test("only admins can see or start a sync", async () => {
  const { conn } = await setup();
  await users.createUser(conn, { email: "boss@x.com", name: "Boss", role: "admin", password: "correct horse battery" });
  const server = createApp(conn, { tokenKey: KEY, jiraFetch: fakeJira().fetchImpl }).listen(0);
  server.on("listening", () => {});
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = async email => (await fetch(base + "/api/login", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: "correct horse battery" }) })).headers.get("set-cookie").split(";")[0];
  const post = (cookie, body = {}) => fetch(base + "/api/data/jira-sync", { method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify(body) });
  try {
    assert.equal((await post(await login("sakshi@x.com"))).status, 403);
    const boss = await login("boss@x.com");
    const { results } = await (await post(boss)).json();
    assert.equal(results[0].ok, true);
    const status = await (await fetch(base + "/api/data/jira-sync", { headers: { Cookie: boss } })).json();
    assert.equal(status.connections[0].ok, true);
    assert.equal(status.syncMinutes, 30);
  } finally {
    server.close();
  }
});
