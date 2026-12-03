const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { DatabaseSync } = require("node:sqlite");
const { openRepo } = require("../server/repo");
const users = require("../server/users");
const { saveData, removeProjects } = require("../server/store");
const { makeFakeData } = require("../server/sources/fake");
const { createApp } = require("../server/index");

const PW = "correct horse battery";
const SAMPLE = fs.readFileSync(path.join(__dirname, "..", "samples", "jira-export-sample.csv"), "utf8");

test("an older database gets the new loaded_at column", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ts-")), "old.db");
  const old = new DatabaseSync(file);
  old.exec("CREATE TABLE projects (key TEXT PRIMARY KEY, name TEXT NOT NULL, source TEXT NOT NULL); INSERT INTO projects VALUES ('A', 'A', 'csv');");
  old.close();
  const conn = await openRepo({ dbFile: file });
  assert.deepEqual({ ...conn.raw.prepare("SELECT key, loaded_at FROM projects").get() }, { key: "A", loaded_at: null });
  await conn.close();
});

test("removing projects drops their tickets and people with nothing left, but keeps linked people", async () => {
  const conn = await openRepo({ dbFile: ":memory:" });
  await saveData(conn, makeFakeData());
  await users.createUser(conn, { email: "a@x.com", name: "Asha", role: "user", member: "Asha Patil", password: PW });
  const keys = conn.raw.prepare("SELECT key FROM projects").all().map(p => p.key);
  assert.equal(await removeProjects(conn, keys), keys.length);
  assert.equal(conn.raw.prepare("SELECT COUNT(*) AS n FROM issues").get().n, 0);
  assert.equal(conn.raw.prepare("SELECT COUNT(*) AS n FROM comments").get().n, 0);
  assert.deepEqual(conn.raw.prepare("SELECT name FROM members").all().map(m => m.name), ["Asha Patil"]);
});

async function withServer(fn) {
  const conn = await openRepo({ dbFile: ":memory:" });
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
  const login = async email => {
    const res = await call("/api/login", { method: "POST", body: { email, password: PW } });
    return res.headers.get("set-cookie").split(";")[0];
  };
  try { await fn({ call, login, conn }); } finally { server.close(); }
}

test("only admins can use the data page and its API", () => withServer(async ({ call, login }) => {
  assert.equal((await call("/api/data/projects")).status, 401);
  const asha = await login("asha@x.com");
  assert.equal((await call("/api/data/projects", { cookie: asha })).status, 403);
  assert.equal((await call("/api/data/import", { method: "POST", cookie: asha, body: { filename: "a.csv", text: SAMPLE } })).status, 403);
  assert.equal((await call("/api/data/projects/PROF", { method: "DELETE", cookie: asha, body: {} })).status, 403);
  assert.equal((await call("/data", { cookie: asha })).headers.get("location"), "/");
  assert.equal((await call("/data", { cookie: await login("boss@x.com") })).status, 200);
}));

test("preview shows what is in the file and saves nothing", () => withServer(async ({ call, login, conn }) => {
  const boss = await login("boss@x.com");
  const res = await call("/api/data/import/preview", { method: "POST", cookie: boss, body: { filename: "export.csv", text: SAMPLE } });
  assert.equal(res.status, 200);
  const p = await res.json();
  assert.equal(p.tickets, 4);
  assert.deepEqual(p.projects.map(x => [x.key, x.tickets, x.open, x.replaces]), [["DEMO", 4, 3, null]]);
  assert.equal(conn.raw.prepare("SELECT COUNT(*) AS n FROM projects WHERE key = 'DEMO'").get().n, 0);
}));

test("import saves the file; importing a project again replaces it", () => withServer(async ({ call, login, conn }) => {
  const boss = await login("boss@x.com");
  const r = await (await call("/api/data/import", { method: "POST", cookie: boss, body: { filename: "export.csv", text: SAMPLE } })).json();
  assert.deepEqual(r, { imported: 4, projects: ["DEMO"] });

  // Same project, now only one ticket: preview says it replaces 4, import leaves 1
  const smaller = SAMPLE.split("\n").slice(0, 2).join("\n") + "\n";
  const p = await (await call("/api/data/import/preview", { method: "POST", cookie: boss, body: { filename: "x.csv", text: smaller } })).json();
  assert.deepEqual(p.projects[0].replaces, { source: "csv", tickets: 4 });
  await call("/api/data/import", { method: "POST", cookie: boss, body: { filename: "x.csv", text: smaller } });
  assert.equal(conn.raw.prepare("SELECT COUNT(*) AS n FROM issues WHERE project_key = 'DEMO'").get().n, 1);

  const list = await (await call("/api/data/projects", { cookie: boss })).json();
  const demo = list.projects.find(x => x.key === "DEMO");
  assert.equal(demo.source, "csv");
  assert.ok(demo.loadedAt > 0);
}));

test("bad uploads get clear errors and change nothing", () => withServer(async ({ call, login, conn }) => {
  const boss = await login("boss@x.com");
  const before = conn.raw.prepare("SELECT COUNT(*) AS n FROM issues").get().n;
  const cases = [
    [{ filename: "notes.txt", text: SAMPLE }, /\.csv file/],
    [{ filename: "a.csv", text: "   " }, /empty/],
    [{ filename: "a.csv", text: "name,age\nbob,3\n" }, /does not look like a Jira CSV/],
    [{ filename: "a.csv", text: "Issue key,Summary,Status,Created\nX-1,a,Done,1/Nov/26 9:00 AM\nX-1,b,Done,1/Nov/26 9:00 AM\n" }, /X-1 appears twice/],
  ];
  for (const [body, msg] of cases) {
    const res = await call("/api/data/import", { method: "POST", cookie: boss, body });
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 40));
    assert.match((await res.json()).error, msg);
  }
  assert.equal(conn.raw.prepare("SELECT COUNT(*) AS n FROM issues").get().n, before);
}));

test("admin can remove a project; unknown project is a 404", () => withServer(async ({ call, login, conn }) => {
  const boss = await login("boss@x.com");
  assert.equal((await call("/api/data/projects/PROF", { method: "DELETE", cookie: boss, body: {} })).status, 200);
  assert.equal(conn.raw.prepare("SELECT COUNT(*) AS n FROM issues WHERE project_key = 'PROF'").get().n, 0);
  assert.equal((await call("/api/data/projects/NOPE", { method: "DELETE", cookie: boss, body: {} })).status, 404);
}));

test("preview warns when a file has exactly Jira's export limit of tickets", () => withServer(async ({ call, login }) => {
  const boss = await login("boss@x.com");
  const csv = n => "Issue key,Summary,Status,Created\n" +
    Array.from({ length: n }, (_, i) => `BIG-${i + 1},t,To Do,1/Nov/26 9:00 AM`).join("\n") + "\n";
  const preview = async n => (await call("/api/data/import/preview",
    { method: "POST", cookie: boss, body: { filename: "big.csv", text: csv(n) } })).json();
  assert.equal((await preview(1000)).exportLimit, 1000);
  assert.equal((await preview(999)).exportLimit, null);
  assert.equal((await preview(10000)).exportLimit, 10000);
  assert.equal((await call("/api/data/import/preview", { method: "POST", cookie: boss,
    body: { filename: "s.csv", text: SAMPLE } }).then(r => r.json())).exportLimit, null);
}));
