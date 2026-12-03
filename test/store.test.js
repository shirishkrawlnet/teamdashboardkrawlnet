const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openRepo } = require("../server/repo");
const { saveData, summary } = require("../server/store");
const { makeFakeData } = require("../server/sources/fake");

const NOW = new Date(2026, 10, 2, 12, 0).getTime();

test("fake data is the same every time for the same seed and time", async () => {
  assert.deepEqual(makeFakeData({ now: NOW }), makeFakeData({ now: NOW }));
});

test("fake data is sensible", async () => {
  const { issues, projects } = makeFakeData({ now: NOW });
  assert.equal(projects.length, 6);
  assert.ok(issues.length > 60);
  for (const i of issues) {
    assert.ok(i.created <= i.statusSince && i.statusSince <= NOW, `${i.key} dates in order`);
    const last = i.history.at(-1);
    if (last) assert.equal(last.to, i.status, `${i.key} history ends at its status`);
    else assert.equal(i.status, "To Do");
    const logged = i.worklogs.reduce((a, w) => a + w.hours, 0);
    assert.ok(Math.abs(logged - i.loggedHours) < 0.01, `${i.key} work logs add up`);
    assert.ok(i.worklogs.every(w => w.hours > 0));
  }
  assert.ok(issues.some(i => i.assignee === null), "some tickets are unassigned");
});

test("saving fake data fills every table and loading twice does not duplicate", async () => {
  const conn = await openRepo({ dbFile: ":memory:" });
  const data = makeFakeData({ now: NOW });
  await saveData(conn, data);
  await saveData(conn, data);
  const count = t => conn.raw.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  assert.equal(count("issues"), data.issues.length);
  assert.equal(count("comments"), data.issues.reduce((a, i) => a + i.comments.length, 0));
  assert.equal(count("members"), 9);
  assert.ok(count("status_changes") > 0 && count("worklogs") > 0);
  assert.equal((await summary(conn)).length, 6);
  assert.ok(await conn.ping());
});

test("re-saving a project removes its tickets that are gone, other projects stay", async () => {
  const conn = await openRepo({ dbFile: ":memory:" });
  const issue = (key, project) => ({ key, project, summary: "x", status: "To Do", statusCategory: "new",
    created: NOW, updated: NOW, statusSince: NOW });
  await saveData(conn, { source: "csv", projects: [{ key: "A" }, { key: "B" }], issues: [issue("A-1", "A"), issue("A-2", "A"), issue("B-1", "B")] });
  await saveData(conn, { source: "csv", projects: [{ key: "A" }], issues: [issue("A-1", "A")] });
  const keys = conn.raw.prepare("SELECT key FROM issues ORDER BY key").all().map(r => r.key);
  assert.deepEqual(keys, ["A-1", "B-1"]);
});

test("bad data is rejected and nothing is half-saved", async () => {
  const conn = await openRepo({ dbFile: ":memory:" });
  const bad = { source: "csv", projects: [{ key: "A" }], issues: [
    { key: "A-1", project: "A", summary: "x", status: "To Do", statusCategory: "new", created: NOW, updated: NOW, statusSince: NaN }] };
  await assert.rejects(() => saveData(conn, bad), /statusSince is not a valid date/);
  await assert.rejects(() => saveData(conn, { ...bad, issues: [{ ...bad.issues[0], project: "Z" }] }), /project Z/);
  assert.equal(conn.raw.prepare("SELECT COUNT(*) AS n FROM projects").get().n, 0);
});
