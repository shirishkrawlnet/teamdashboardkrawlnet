// The SQLite -> MongoDB copy (scripts/migrate-to-mongo.js). Needs a MongoDB, so it runs with npm run test:mongo.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createSqliteRepo } = require("../server/repo/sqlite");
const { openRepo } = require("../server/repo");
const { mongoTarget, MONGO } = require("./support");
const { migrate } = require("../scripts/migrate-to-mongo");
const users = require("../server/users");
const { saveData, summary } = require("../server/store");
const { saveSettings, getSettings } = require("../server/settings");
const { loadStatusMap } = require("../server/statuses");
const { getDashboard } = require("../server/dashboard");
const { getTimeline, timelinePeople } = require("../server/timeline");
const { makeFakeData } = require("../server/sources/fake");

const NOW = new Date(2026, 10, 2, 12, 0).getTime();
const PW = "correct horse battery";
const opts = { skip: !MONGO && "needs MongoDB: run npm run test:mongo" };

// A SQLite file that looks like real use: data, logins, a Jira token, an admin's edits, a session
async function makeSqliteFile() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ts-mig-")), "team-status.db");
  const lite = createSqliteRepo(file);
  await saveData(lite, makeFakeData({ now: NOW }));
  await saveData(lite, { source: "jira", projects: [{ key: "ZZ", name: "Zyte" }], issues: [] }, NOW, { site: "https://zyte.atlassian.net" });
  await users.createUser(lite, { email: "boss@x.com", name: "Boss", role: "admin", password: PW });
  const asha = await users.createUser(lite, { email: "asha@x.com", name: "Asha", role: "user", member: "Asha Patil", password: PW });
  await users.createSession(lite, asha.id, 12);
  await lite.insertConnection({ user_id: asha.id, label: "zyte", base_url: "https://zyte.atlassian.net", email: "a@zyte.com",
    token_enc: "v1:abc:def:ghi", token_hint: "D095", projects: "PROF,AMAZON", created: NOW });
  await lite.setConnectionTest(1, NOW, true, "Works");
  await lite.markSynced(1, NOW, "5 tickets updated");
  await lite.updateMember("Neha Rao", { hidden: 1, team: "Platform" });
  await lite.setStatusOverride("In QA", "review");
  await saveSettings(lite, { days: 30, syncMinutes: 0 });
  await lite.close();
  return file;
}

test("the copy has the same counts and the app gives the same answers on MongoDB", opts, async () => {
  const file = await makeSqliteFile();
  const target = await mongoTarget();
  const result = await migrate({ sqliteFile: file, mongoUri: target.uri, mongoDb: target.db, log: () => {} });
  assert.equal(result.ok, true, JSON.stringify(result.counts));
  assert.ok(result.counts.issues[0] > 60 && result.counts.comments[0] > 0 && result.counts.users[0] === 2);

  const lite = createSqliteRepo(file);
  const mongo = await openRepo({ dbDriver: "mongodb", mongoUri: target.uri, mongoDb: target.db });
  try {
    const same = async (name, fn) => assert.deepEqual(structuredClone(await fn(mongo)), structuredClone(await fn(lite)), name);
    await same("project summary", r => summary(r));
    await same("settings", r => getSettings(r));
    await same("status choices", async r => [...(await loadStatusMap(r))]);
    await same("team dashboard", r => getDashboard(r, { now: NOW }));
    await same("registered-only dashboard", r => getDashboard(r, { now: NOW, onlyRegistered: true }));
    await same("a user's dashboard", r => getDashboard(r, { now: NOW, onlyMember: "Asha Patil" }));
    await same("timeline", r => getTimeline(r, "Asha Patil", { now: NOW, days: 30 }));
    await same("people pickers", r => timelinePeople(r));
    await same("settings page people", r => r.adminMembers());
    await same("logins", async r => (await r.userRows()).map(u => ({ ...u, last_login: u.last_login ?? null })));
    await same("Jira tokens", r => r.connectionRows());
    await same("project on another site", r => r.projectOnOtherSite("ZZ", "https://other.atlassian.net"));

    // Logins still work, sessions were not copied, and new numbers continue after the copied ones
    assert.ok(await users.checkLogin(mongo, "asha@x.com", PW));
    assert.equal(await mongo.raw.collection("sessions").countDocuments(), 0);
    assert.equal((await users.createUser(mongo, { email: "new@x.com", name: "New", role: "user", password: PW })).id, 3);
    assert.equal(await mongo.insertConnection({ user_id: 1, label: "n", base_url: "https://x.atlassian.net", email: "e@x.com",
      token_enc: "t", token_hint: "1234", projects: null, created: NOW }), 2);
  } finally {
    await lite.close();
    await mongo.close();
  }
});

test("it refuses to write over existing MongoDB data unless told to", opts, async () => {
  const file = await makeSqliteFile();
  const target = await mongoTarget();
  const args = { sqliteFile: file, mongoUri: target.uri, mongoDb: target.db, log: () => {} };
  assert.equal((await migrate(args)).ok, true);
  await assert.rejects(() => migrate(args), /already has data.*--replace/s);
  const again = await migrate({ ...args, replace: true });
  assert.equal(again.ok, true, "replacing gives the same counts, no duplicates");
  await assert.rejects(() => migrate({ ...args, sqliteFile: path.join(os.tmpdir(), "nope.db") }), /not found/);
});
