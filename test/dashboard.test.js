const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { openRepo } = require("../server/repo");
const { saveData } = require("../server/store");
const { makeFakeData } = require("../server/sources/fake");
const { parseJiraCsv } = require("../server/sources/csv");
const { groupFor, countRework } = require("../server/statuses");
const { getDashboard } = require("../server/dashboard");
const { workedOnKeys } = require("../server/timeline");

const NOW = new Date(2026, 10, 2, 12, 0).getTime();
const D = 24 * 3600e3;

test("Jira status names are grouped into dashboard columns", async () => {
  const cases = [
    ["To Do", "new", "todo"], ["Backlog", "new", "todo"], ["In Progress", "indeterminate", "progress"],
    ["Code Review", "indeterminate", "review"], ["Peer Review", "indeterminate", "review"],
    ["In QA", "indeterminate", "qa"], ["Ready for QA", "indeterminate", "qa"], ["Testing", "indeterminate", "qa"],
    ["Blocked", "indeterminate", "blocked"], ["On Hold", "new", "blocked"], ["Done", "done", "done"],
    ["Won't Fix", "done", "done"], ["Development", "indeterminate", "progress"],
    // no category (status history): guessed from the name
    ["Closed", null, "done"], ["Open", null, "todo"], ["In QA", null, "qa"],
  ];
  for (const [name, cat, want] of cases) assert.equal(groupFor(name, cat), want, `${name} (${cat})`);
});

test("rework counts moves from QA back to development only", async () => {
  assert.equal(countRework([
    { from: "To Do", to: "In Progress" }, { from: "In Progress", to: "In QA" },
    { from: "In QA", to: "In Progress" }, { from: "In Progress", to: "In QA" },
    { from: "In QA", to: "Done" },
  ]), 1);
});

test("dashboard counts rework from fake data history and matches the generator", async () => {
  const conn = await openRepo({ dbFile: ":memory:" });
  const data = makeFakeData({ now: NOW });
  await saveData(conn, data);
  const dash = await getDashboard(conn, { now: NOW });
  assert.equal(dash.tickets.length, data.issues.length, "fake data is all within 14 days");
  assert.ok(dash.tickets.some(t => t.iterations > 0));
  assert.ok(dash.tickets.every(t => t.hasHistory));
  assert.equal(dash.members.length, 9);
  assert.deepEqual(dash.sources, ["fake"]);
  assert.deepEqual(dash.statuses.map(s => s.id), ["todo", "progress", "review", "qa", "blocked", "done"]);
});

test("old closed tickets are left out, open ones stay", async () => {
  const conn = await openRepo({ dbFile: ":memory:" });
  const issue = (key, cat, at) => ({ key, project: "A", summary: "x", status: cat === "done" ? "Done" : "To Do",
    statusCategory: cat, created: at, updated: at, statusSince: at });
  await saveData(conn, { source: "csv", projects: [{ key: "A" }], issues: [
    issue("A-1", "done", NOW - 30 * D), issue("A-2", "done", NOW - 2 * D), issue("A-3", "new", NOW - 90 * D)] });
  assert.deepEqual((await getDashboard(conn, { now: NOW })).tickets.map(t => t.key), ["A-2", "A-3"]);
});

test("CSV tickets have no history, members come from assignees", async () => {
  const conn = await openRepo({ dbFile: ":memory:" });
  await saveData(conn, parseJiraCsv(fs.readFileSync(path.join(__dirname, "..", "samples", "jira-export-sample.csv"), "utf8")));
  const dash = await getDashboard(conn, { now: NOW });
  assert.ok(dash.tickets.every(t => !t.hasHistory));
  assert.deepEqual(dash.members.map(m => [m.name, m.team]),
    [["Asha Patil", "No team"], ["Meera Joshi", "No team"], ["Priya Nair", "No team"]]);
  assert.equal(dash.tickets.find(t => t.key === "DEMO-102").status, "qa");
});

test("a user sees only tickets they worked on (also ones now with others) and only themselves", async () => {
  const conn = await openRepo({ dbFile: ":memory:" });
  await saveData(conn, makeFakeData({ now: NOW }));
  const dash = await getDashboard(conn, { now: NOW, onlyMember: "Asha Patil" });
  assert.ok(dash.tickets.length > 0);
  const worked = new Set(await workedOnKeys(conn, "Asha Patil"));
  assert.ok(dash.tickets.every(t => worked.has(t.key)), "nothing she did not work on");
  assert.ok(dash.tickets.some(t => t.assignee === "Asha Patil"));
  assert.ok(dash.tickets.some(t => t.assignee !== "Asha Patil"), "reassigned tickets are included");
  assert.deepEqual(dash.members.map(m => m.name), ["Asha Patil"]);
  assert.deepEqual(dash.projects.map(p => p.key), [...new Set(dash.tickets.map(t => t.project))].sort());
  // Not linked to anyone: sees nothing (never everything)
  const none = await getDashboard(conn, { now: NOW, onlyMember: "" });
  assert.equal(none.tickets.length, 0);
  assert.equal(none.members.length, 0);
});
