const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openTestRepo } = require("./support");
const users = require("../server/users");
const { saveData } = require("../server/store");
const { getIdleReport, weekStartOf } = require("../server/idle");
const { createApp } = require("../server/index");

const PW = "correct horse battery";
const D = 24 * 3600e3;
// Thursday 5 Nov 2026, noon. Mon 2, Tue 3, Wed 4 are finished days; Thu is today; Fri is still to come.
const NOW = new Date(2026, 10, 5, 12, 0).getTime();
const at = (day, hour = 12) => new Date(2026, 10, day, hour, 0).getTime();   // November 2026 on the server's clock
const MEMBERS = [{ name: "Asha Patil", team: "Core" }, { name: "Ravi Kumar" }, { name: "Meera Joshi" }];

async function setup() {
  const conn = await openTestRepo();
  await saveData(conn, { source: "fake", projects: [{ key: "A" }], issues: [
    // Asha: in progress from Monday 9:00, blocked Tuesday 10:00 to Wednesday 9:00, then in progress again
    { key: "A-1", project: "A", summary: "Work", status: "In Progress", statusCategory: "indeterminate", assignee: "Asha Patil",
      created: at(2, 8), updated: at(4), statusSince: at(4, 9),
      history: [{ at: at(2, 9), from: "To Do", to: "In Progress", author: "Asha Patil" },
        { at: at(3, 10), from: "In Progress", to: "Blocked", author: "Asha Patil" },
        { at: at(4, 9), from: "Blocked", to: "In Progress", author: "Asha Patil" }],
      assignments: [{ at: at(2, 8), from: null, to: "Asha Patil" }],
      worklogs: [{ at: at(2, 11), author: "Asha Patil", hours: 8 }, { at: at(3, 11), author: "Asha Patil", hours: 3 },
        // last week: Friday 30 Oct 3h and Saturday 31 Oct 2h
        { at: new Date(2026, 9, 30, 11).getTime(), author: "Asha Patil", hours: 3 },
        { at: new Date(2026, 9, 31, 11).getTime(), author: "Asha Patil", hours: 2 }] },
  ] });
  // Meera: a CSV ticket has no history, so it cannot show that she was actively working
  await saveData(conn, { source: "csv", projects: [{ key: "C" }], issues: [
    { key: "C-1", project: "C", summary: "From CSV", status: "In Progress", statusCategory: "indeterminate", assignee: "Meera Joshi",
      created: at(2, 8), updated: at(2, 8), statusSince: at(2, 8) }] });
  return conn;
}

test("each finished day is full, partial, unlogged or none; idle hours are the gap to an 8 hour day", async () => {
  const conn = await setup();
  const r = await getIdleReport(conn, MEMBERS, { now: NOW });
  assert.equal(r.hoursPerDay, 8);
  assert.deepEqual(r.days.map(d => [d.label, d.date, d.state]), [["Mon", "2026-11-02", "past"], ["Tue", "2026-11-03", "past"],
    ["Wed", "2026-11-04", "past"], ["Thu", "2026-11-05", "today"], ["Fri", "2026-11-06", "future"]]);
  const asha = r.people.find(p => p.name === "Asha Patil");
  assert.deepEqual(asha.days.map(d => [d.logged, d.idle, d.kind]), [[8, 0, "full"], [3, 5, "partial"], [0, 8, "unlogged"], [0, 8, "unlogged"], [0, 0, null]]);
  // Today is not over, so it is not counted: 3 finished days, 24h, 11h logged, 13h idle
  assert.deepEqual(asha.totals, { logged: 11, weekendLogged: 0, workingDays: 3, capacity: 24, loggedInDays: 11, idle: 13, unloggedDays: 1, noWorkDays: 0 });
  const ravi = r.people.find(p => p.name === "Ravi Kumar");
  assert.deepEqual(ravi.days.map(d => d.kind), ["none", "none", "none", "none", null]);
  assert.equal(ravi.totals.idle, 24);
  assert.equal(r.people.find(p => p.name === "Meera Joshi").days[0].kind, "none", "a ticket without history is not proof of work");
});

test("the team totals add up and the most idle person is first", async () => {
  const conn = await setup();
  const r = await getIdleReport(conn, MEMBERS, { now: NOW });
  assert.deepEqual(r.people.map(p => p.name), ["Meera Joshi", "Ravi Kumar", "Asha Patil"]);
  assert.equal(r.totals.idle, 24 + 24 + 13);
  assert.equal(r.totals.loggedInDays, 11);
  assert.equal(r.people[0].team, "");
  assert.equal(r.people[2].team, "Core");
});

test("time spent Blocked is not active work", async () => {
  const conn = await setup();
  // Tuesday 15:00: Asha has been Blocked since 10:00, but was in progress 0:00 to 10:00 that day
  const early = await getIdleReport(conn, [MEMBERS[0]], { now: at(3, 15) });
  assert.equal(early.people[0].days[1].active, true);
  // Remove the morning: a ticket that is blocked all day is not active
  const conn2 = await openTestRepo();
  await saveData(conn2, { source: "fake", projects: [{ key: "B" }], issues: [
    { key: "B-1", project: "B", summary: "Stuck", status: "Blocked", statusCategory: "indeterminate", assignee: "Asha Patil",
      created: at(2, 8), updated: at(2, 8), statusSince: at(2, 8),
      history: [{ at: at(2, 8), from: "To Do", to: "Blocked", author: "Asha Patil" }],
      assignments: [{ at: at(2, 8), from: null, to: "Asha Patil" }] }] });
  const r = await getIdleReport(conn2, [MEMBERS[0]], { now: NOW });
  assert.deepEqual(r.people[0].days.slice(0, 4).map(d => d.kind), ["none", "none", "none", "none"]);
});

test("last week: all days are finished, weekend work is shown separately, a shorter day changes the gap", async () => {
  const conn = await setup();
  const r = await getIdleReport(conn, [MEMBERS[0]], { now: NOW, weekOffset: -1, hoursPerDay: 6 });
  assert.equal(r.days[0].date, "2026-10-26");
  assert.ok(r.days.every(d => d.state === "past"));
  const t = r.people[0].totals;
  assert.deepEqual([t.workingDays, t.capacity, t.loggedInDays, t.weekendLogged, t.idle], [5, 30, 3, 2, 27]);
});

test("weeks start on Monday", () => {
  for (const day of [2, 3, 5]) assert.equal(weekStartOf(new Date(2026, 10, day, 15).getTime()).getDay(), 1);
  assert.equal(weekStartOf(new Date(2026, 10, 8, 15).getTime()).getDate(), 2);   // Sunday belongs to the week before
  assert.equal(weekStartOf(NOW, -1).getDate(), 26);
});

async function withServer(fn) {
  const conn = await setup();
  await users.createUser(conn, { email: "boss@x.com", name: "Boss", role: "admin", password: PW });
  await users.createUser(conn, { email: "asha@x.com", name: "Asha", role: "user", member: "Asha Patil", password: PW });
  await users.createUser(conn, { email: "ravi@x.com", name: "Ravi", role: "user", member: "Ravi Kumar", password: PW });
  await users.createUser(conn, { email: "meera@x.com", name: "Meera", role: "user", member: "Meera Joshi", password: PW });
  await conn.updateMember("Meera Joshi", { hidden: 1 });
  const server = createApp(conn).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (p, cookie) => fetch(base + p, { headers: cookie ? { Cookie: cookie } : {} });
  const login = async email => (await fetch(base + "/api/login", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: PW }) })).headers.get("set-cookie").split(";")[0];
  try { await fn({ call, login, conn }); } finally { server.close(); }
}

test("admin sees every registered, visible person; a user sees only their own row", () => withServer(async ({ call, login }) => {
  assert.equal((await call("/api/idle")).status, 401);
  const boss = await login("boss@x.com"), asha = await login("asha@x.com");
  const all = await (await call("/api/idle", boss)).json();
  assert.deepEqual(all.people.map(p => p.name).sort(), ["Asha Patil", "Ravi Kumar"], "Meera is hidden, Boss has no Jira person");
  assert.equal(all.days.length, 5);
  assert.equal(all.hoursPerDay, 8);

  const one = await (await call("/api/idle?as=Ravi%20Kumar", boss)).json();
  assert.deepEqual(one.people.map(p => p.name), ["Ravi Kumar"]);

  // A user cannot look at anyone else, whatever they ask for
  const mine = await (await call("/api/idle?as=Ravi%20Kumar&member=Ravi%20Kumar", asha)).json();
  assert.deepEqual(mine.people.map(p => p.name), ["Asha Patil"]);

  const last = await (await call("/api/idle?week=-1", boss)).json();
  const gap = all.weekStart - last.weekStart;
  assert.ok(gap > 6.5 * D && gap < 7.5 * D, "one week earlier");
  const tooFar = await (await call("/api/idle?week=-999", boss)).json();
  assert.ok(all.weekStart - tooFar.weekStart < 51 * 7 * D, "stops at 50 weeks back");
}));

test("the working day comes from Settings", () => withServer(async ({ call, login, conn }) => {
  await conn.setSettings([["workHours", 6]]);
  const boss = await login("boss@x.com");
  assert.equal((await (await call("/api/idle", boss)).json()).hoursPerDay, 6);
}));
