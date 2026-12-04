const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openTestRepo, rows, count } = require("./support");
const users = require("../server/users");
const { saveData, removeProjects } = require("../server/store");
const { makeFakeData } = require("../server/sources/fake");
const { getSettings, saveSettings } = require("../server/settings");
const { makeGrouper, countRework } = require("../server/statuses");
const { getDashboard } = require("../server/dashboard");
const { createApp } = require("../server/index");

const PW = "correct horse battery";
const NOW = new Date(2026, 10, 2, 12, 0).getTime();
const D = 24 * 3600e3;

test("settings have defaults and only accept sensible whole numbers", async () => {
  const conn = await openTestRepo();
  assert.deepEqual(await getSettings(conn), { staleDays: 3, wipLimit: 4, days: 14, syncMinutes: 30, syncDays: 90, workHours: 8 });
  assert.deepEqual(await saveSettings(conn, { staleDays: 5, unknown: 9 }), { staleDays: 5, wipLimit: 4, days: 14, syncMinutes: 30, syncDays: 90, workHours: 8 });
  await assert.rejects(() => saveSettings(conn, { days: 0 }), /from 1 to 365/);
  await assert.rejects(() => saveSettings(conn, { workHours: 0 }), /from 1 to 24/);
  assert.equal((await saveSettings(conn, { workHours: 7 })).workHours, 7);
  await assert.rejects(() => saveSettings(conn, { wipLimit: 2.5 }), /whole number/);
  assert.equal((await getSettings(conn)).staleDays, 5);
});

test("the dashboard period comes from settings", async () => {
  const conn = await openTestRepo();
  const issue = (key, at) => ({ key, project: "A", summary: "x", status: "Done", statusCategory: "done", created: at, updated: at, statusSince: at });
  await saveData(conn, { source: "csv", projects: [{ key: "A" }], issues: [issue("A-1", NOW - 20 * D), issue("A-2", NOW - 2 * D)] });
  assert.equal((await getDashboard(conn, { now: NOW })).tickets.length, 1);
  await saveSettings(conn, { days: 30 });
  const dash = await getDashboard(conn, { now: NOW });
  assert.equal(dash.tickets.length, 2);
  assert.equal(dash.days, 30);
  assert.deepEqual(dash.settings, { staleDays: 3, wipLimit: 4 });
});

test("admin status choices win over the automatic guess, also for rework", async () => {
  const group = makeGrouper(new Map([["dev testing", "progress"], ["in qa", "review"]]));
  assert.equal(group("Dev Testing", "indeterminate"), "progress", "would be qa automatically");
  assert.equal(group("Ready for QA", "indeterminate"), "qa", "no override: automatic");
  // With In QA moved to Code Review, going back from it is no longer rework
  assert.equal(countRework([{ from: "In QA", to: "In Progress" }], group), 0);
  assert.equal(countRework([{ from: "In QA", to: "In Progress" }]), 1);
});

test("hidden people and their tickets are left out of the team view only", async () => {
  const conn = await openTestRepo();
  await saveData(conn, makeFakeData({ now: NOW }));
  await conn.updateMember("Asha Patil", { hidden: 1 });
  const team = await getDashboard(conn, { now: NOW });
  assert.ok(!team.members.some(m => m.name === "Asha Patil"));
  assert.ok(!team.tickets.some(t => t.assignee === "Asha Patil"));
  // Asha herself still sees her own tickets
  assert.ok((await getDashboard(conn, { now: NOW, onlyMember: "Asha Patil" })).tickets.length > 0);
});

test("admin edits to people survive re-imports and removing all projects", async () => {
  const conn = await openTestRepo();
  await saveData(conn, makeFakeData({ now: NOW }));
  await conn.updateMember("Asha Patil", { team: "Platform", role: "Architect" });
  await saveData(conn, makeFakeData({ now: NOW }));
  const asha = (await rows(conn, "members")).find(m => m.name === "Asha Patil");
  assert.deepEqual({ team: asha.team, role: asha.role }, { team: "Platform", role: "Architect" });
  await removeProjects(conn, (await rows(conn, "projects")).map(p => p.key));
  assert.deepEqual((await rows(conn, "members")).map(m => m.name), ["Asha Patil"]);
});

// ---- through the web server
async function withServer(fn) {
  const conn = await openTestRepo();
  await saveData(conn, makeFakeData());
  await users.createUser(conn, { email: "boss@x.com", name: "Boss", role: "admin", password: PW });
  await users.createUser(conn, { email: "asha@x.com", name: "Asha", role: "user", member: "Asha Patil", password: PW });
  const server = createApp(conn).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (p, { method = "GET", body, cookie } = {}) => fetch(base + p, {
    method, redirect: "manual",
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body && JSON.stringify(body),
  });
  const login = async email => (await call("/api/login", { method: "POST", body: { email, password: PW } }))
    .headers.get("set-cookie").split(";")[0];
  try { await fn({ call, login, conn }); } finally { server.close(); }
}

test("only admins can use the settings page and its API", () => withServer(async ({ call, login }) => {
  const asha = await login("asha@x.com");
  for (const [method, p, body] of [["GET", "/api/admin/statuses"], ["PUT", "/api/admin/statuses", { name: "Done", group: "qa" }],
    ["GET", "/api/admin/members"], ["PATCH", "/api/admin/members", { name: "Asha Patil", hidden: true }],
    ["GET", "/api/admin/settings"], ["PUT", "/api/admin/settings", { days: 99 }]]) {
    assert.equal((await call(p, { method, body, cookie: asha })).status, 403, `${method} ${p}`);
    assert.equal((await call(p, { method, body })).status, 401, `${method} ${p} logged out`);
  }
  assert.equal((await call("/settings", { cookie: asha })).headers.get("location"), "/");
  assert.equal((await call("/settings", { cookie: await login("boss@x.com") })).status, 200);
}));

test("admin lists statuses and moves one to another column", () => withServer(async ({ call, login }) => {
  const boss = await login("boss@x.com");
  const list = async () => (await (await call("/api/admin/statuses", { cookie: boss })).json()).statuses;
  const qa = (await list()).find(s => s.name === "In QA");
  assert.deepEqual([qa.auto, qa.override, qa.group], ["qa", null, "qa"]);
  assert.ok(qa.tickets > 0);

  assert.equal((await call("/api/admin/statuses", { method: "PUT", cookie: boss, body: { name: "In QA", group: "review" } })).status, 200);
  assert.equal((await list()).find(s => s.name === "In QA").group, "review");
  const dash = await (await call("/api/dashboard", { cookie: boss })).json();
  assert.ok(dash.tickets.filter(t => t.statusName === "In QA").every(t => t.status === "review"));

  await call("/api/admin/statuses", { method: "PUT", cookie: boss, body: { name: "in qa", group: null } });
  assert.equal((await list()).find(s => s.name === "In QA").override, null, "back to automatic (name match ignores case)");
  assert.equal((await call("/api/admin/statuses", { method: "PUT", cookie: boss, body: { name: "In QA", group: "nope" } })).status, 400);
}));

test("admin sets team, role and hidden for a person", () => withServer(async ({ call, login }) => {
  const boss = await login("boss@x.com");
  const patch = body => call("/api/admin/members", { method: "PATCH", cookie: boss, body });
  assert.equal((await patch({ name: "Asha Patil", team: "Platform", role: "Architect" })).status, 200);
  assert.equal((await patch({ name: "Neha Rao", hidden: true })).status, 200);
  assert.equal((await patch({ name: "Nobody", team: "X" })).status, 400);
  assert.equal((await patch({ name: "Neha Rao", hidden: "yes" })).status, 400);

  const { members, teams } = await (await call("/api/admin/members", { cookie: boss })).json();
  const asha = members.find(m => m.name === "Asha Patil");
  assert.deepEqual([asha.team, asha.role, asha.edited, asha.logins], ["Platform", "Architect", true, "asha@x.com"]);
  assert.ok(teams.includes("Platform"));
  assert.equal(members.find(m => m.name === "Neha Rao").hidden, true);

  const dash = await (await call("/api/dashboard", { cookie: boss })).json();
  assert.equal(dash.members.find(m => m.name === "Asha Patil").team, "Platform");
  assert.ok(!dash.members.some(m => m.name === "Neha Rao"));
}));

test("admin changes dashboard numbers; bad values are refused", () => withServer(async ({ call, login }) => {
  const boss = await login("boss@x.com");
  const res = await call("/api/admin/settings", { method: "PUT", cookie: boss, body: { staleDays: 7, wipLimit: 6, days: 30 } });
  assert.deepEqual((await res.json()).settings, { staleDays: 7, wipLimit: 6, days: 30, syncMinutes: 30, syncDays: 90, workHours: 8 });
  const dash = await (await call("/api/dashboard", { cookie: boss })).json();
  assert.equal(dash.days, 30);
  assert.deepEqual(dash.settings, { staleDays: 7, wipLimit: 6 });
  const bad = await call("/api/admin/settings", { method: "PUT", cookie: boss, body: { days: 1000 } });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /Dashboard period/);
}));
