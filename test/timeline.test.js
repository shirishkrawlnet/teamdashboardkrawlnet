const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { openRepo } = require("../server/repo");
const users = require("../server/users");
const { saveData } = require("../server/store");
const { makeFakeData } = require("../server/sources/fake");
const { parseJiraCsv } = require("../server/sources/csv");
const { getTimeline } = require("../server/timeline");
const { createApp } = require("../server/index");

const PW = "correct horse battery";
const NOW = new Date(2026, 10, 2, 12, 0).getTime();
const D = 24 * 3600e3, H = 3600e3;

// One ticket, now with Ravi, that went through Asha's and Neha's hands
function handedOver() {
  const t0 = NOW - 10 * D;
  return {
    source: "fake", projects: [{ key: "A" }],
    issues: [
      { key: "A-1", project: "A", summary: "Handed over", status: "In Progress", statusCategory: "indeterminate",
        assignee: "Ravi Kumar", created: t0, updated: NOW - D, statusSince: t0 + 5 * D,
        history: [{ at: t0 + D, from: "To Do", to: "In Progress", author: "Asha Patil" },
          { at: t0 + 3 * D, from: "In Progress", to: "In QA", author: "Asha Patil" },
          { at: t0 + 5 * D, from: "In QA", to: "In Progress", author: "Neha Rao" }],
        assignments: [{ at: t0, from: null, to: "Asha Patil" }, { at: t0 + 3 * D, from: "Asha Patil", to: "Neha Rao" },
          { at: t0 + 5 * D, from: "Neha Rao", to: "Ravi Kumar" }],
        worklogs: [{ at: t0 + 2 * D, author: "Asha Patil", hours: 3 }],
        comments: [{ at: t0 + 2 * D, author: "Meera Joshi", body: "Only a comment" }] },
      // Only commented: must not count as worked on
      { key: "A-2", project: "A", summary: "Commented only", status: "To Do", statusCategory: "new",
        assignee: "Ravi Kumar", created: t0, updated: t0, statusSince: t0,
        comments: [{ at: t0 + D, author: "Asha Patil", body: "hi" }] },
    ],
  };
}

test("a ticket stays on the timeline of everyone who had it, logged time on it or moved it", async () => {
  const conn = await openRepo({ dbFile: ":memory:" });
  await saveData(conn, handedOver());
  const asha = await getTimeline(conn, "Asha Patil", { now: NOW });
  assert.deepEqual(asha.tickets.map(t => t.key), ["A-1"], "A-2 was only commented on");
  const t = asha.tickets[0];
  assert.equal(t.isMineNow, false);
  assert.equal(t.assignee, "Ravi Kumar");
  assert.deepEqual(t.mine, [{ start: NOW - 10 * D, end: NOW - 7 * D }], "assigned to Asha for 3 days");
  assert.equal(t.myHours, 3);
  assert.equal(t.myMoves.length, 2);
  assert.equal(t.iterations, 1, "QA sent it back once");
  assert.deepEqual(t.statusBars.map(s => s.group), ["todo", "progress", "qa", "progress"]);

  assert.deepEqual((await getTimeline(conn, "Neha Rao", { now: NOW })).tickets.map(t => t.key), ["A-1"]);
  assert.deepEqual((await getTimeline(conn, "Ravi Kumar", { now: NOW })).tickets.map(t => t.key).sort(), ["A-1", "A-2"]);
  assert.equal((await getTimeline(conn, "Meera Joshi", { now: NOW })).tickets.length, 0, "a comment alone does not count");
});

test("the period leaves out tickets with nothing in it", async () => {
  const conn = await openRepo({ dbFile: ":memory:" });
  const old = NOW - 100 * D;
  await saveData(conn, { source: "csv", projects: [{ key: "B" }], issues: [
    { key: "B-1", project: "B", summary: "Old", status: "Done", statusCategory: "done", assignee: "Asha Patil",
      created: old, updated: old + D, statusSince: old + D, worklogs: [{ at: old, author: "Asha Patil", hours: 1 }] }] });
  assert.equal((await getTimeline(conn, "Asha Patil", { now: NOW, days: 30 })).tickets.length, 0);
  assert.equal((await getTimeline(conn, "Asha Patil", { now: NOW, days: 180 })).tickets.length, 1);
});

test("CSV data: current assignee and time logs count; the assignment start is marked as a guess", async () => {
  const conn = await openRepo({ dbFile: ":memory:" });
  await saveData(conn, parseJiraCsv(fs.readFileSync(path.join(__dirname, "..", "samples", "jira-export-sample.csv"), "utf8")));
  const asha = (await getTimeline(conn, "Asha Patil", { now: new Date(2026, 10, 2).getTime(), days: 90 })).tickets;
  // DEMO-101 is hers; DEMO-102 is Priya's now but Asha logged time on it
  assert.deepEqual(asha.map(t => t.key).sort(), ["DEMO-101", "DEMO-102"]);
  assert.equal(asha.find(t => t.key === "DEMO-101").guessed, true);
  assert.equal(asha.find(t => t.key === "DEMO-102").isMineNow, false);
  assert.equal(asha.find(t => t.key === "DEMO-102").myHours, 7);
});

test("fake data has hand-overs, so some tickets are on more than one person's timeline", async () => {
  const conn = await openRepo({ dbFile: ":memory:" });
  await saveData(conn, makeFakeData({ now: NOW }));
  const asha = (await getTimeline(conn, "Asha Patil", { now: NOW, days: 30 })).tickets;
  assert.ok(asha.some(t => t.isMineNow) && asha.some(t => !t.isMineNow));
  assert.ok(asha.every(t => t.mine.length || t.myHours || t.myMoves.length));
});

async function withServer(fn) {
  const conn = await openRepo({ dbFile: ":memory:" });
  await saveData(conn, handedOver());
  await users.createUser(conn, { email: "boss@x.com", name: "Boss", role: "admin", password: PW });
  await users.createUser(conn, { email: "asha@x.com", name: "Asha", role: "user", member: "Asha Patil", password: PW });
  await users.createUser(conn, { email: "meera@x.com", name: "Meera", role: "user", member: "Meera Joshi", password: PW });
  const server = createApp(conn).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (p, cookie) => fetch(base + p, { headers: cookie ? { Cookie: cookie } : {} });
  const login = async email => (await fetch(base + "/api/login", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: PW }) })).headers.get("set-cookie").split(";")[0];
  try { await fn({ call, login }); } finally { server.close(); }
}

test("a user only ever gets their own timeline; an admin picks anyone", () => withServer(async ({ call, login }) => {
  assert.equal((await call("/api/timeline")).status, 401);
  const asha = await login("asha@x.com");
  const own = await (await call("/api/timeline?member=Ravi%20Kumar&days=365", asha)).json();
  assert.equal(own.member, "Asha Patil", "member= is ignored for users");
  assert.deepEqual(own.people, []);
  assert.deepEqual(own.tickets.map(t => t.key), ["A-1"]);

  const meera = await (await call("/api/timeline?days=365", await login("meera@x.com"))).json();
  assert.equal(meera.tickets.length, 0, "commenting did not give Meera access to the ticket");

  const boss = await login("boss@x.com");
  const neha = await (await call("/api/timeline?member=Neha%20Rao&days=365", boss)).json();
  assert.equal(neha.member, "Neha Rao");
  assert.deepEqual(neha.tickets.map(t => t.key), ["A-1"]);
  assert.ok(neha.people.some(p => p.name === "Asha Patil"), "earlier assignees are in the person list");
}));
