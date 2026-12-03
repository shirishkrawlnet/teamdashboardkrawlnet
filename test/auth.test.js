const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openRepo } = require("../server/repo");
const users = require("../server/users");
const { saveData } = require("../server/store");
const { makeFakeData } = require("../server/sources/fake");
const { createApp } = require("../server/index");
const { workedOnKeys } = require("../server/timeline");

const PW = "correct horse battery";

test("passwords are hashed, never stored as text", async () => {
  const conn = await openRepo({ dbFile: ":memory:" });
  await users.createUser(conn, { email: "A@x.com", name: "A", role: "admin", password: PW });
  const row = conn.raw.prepare("SELECT * FROM users").get();
  assert.equal(row.email, "a@x.com");
  assert.ok(row.password_hash.startsWith("scrypt$"));
  assert.ok(!row.password_hash.includes(PW));
  assert.ok(users.verifyPassword(PW, row.password_hash));
  assert.ok(!users.verifyPassword("wrong password!", row.password_hash));
});

test("user rules: valid fields, short passwords, duplicates, always one admin", async () => {
  const conn = await openRepo({ dbFile: ":memory:" });
  await assert.rejects(() => users.createUser(conn, { email: "bad", name: "A", role: "admin", password: PW }), /valid email/);
  await assert.rejects(() => users.createUser(conn, { email: "a@x.com", name: "A", role: "boss", password: PW }), /Role/);
  await assert.rejects(() => users.createUser(conn, { email: "a@x.com", name: "A", role: "admin", password: "short" }), /at least 10/);
  const admin = await users.createUser(conn, { email: "a@x.com", name: "A", role: "admin", password: PW });
  await assert.rejects(() => users.createUser(conn, { email: "A@X.com", name: "B", role: "user", password: PW }), /already exists/);
  await assert.rejects(() => users.updateUser(conn, admin.id, { active: false }), /at least one active admin/);
  await assert.rejects(() => users.updateUser(conn, admin.id, { role: "user" }), /at least one active admin/);
});

test("disabled users and expired sessions cannot get in", async () => {
  const conn = await openRepo({ dbFile: ":memory:" });
  await users.createUser(conn, { email: "a@x.com", name: "A", role: "admin", password: PW });
  const u = await users.createUser(conn, { email: "u@x.com", name: "U", role: "user", password: PW });
  const token = await users.createSession(conn, u.id, 1, 1000);
  assert.equal((await users.sessionUser(conn, token, 2000)).id, u.id);
  assert.equal(await users.sessionUser(conn, token, 1000 + 3600e3 + 1), null, "expired");
  assert.equal(conn.raw.prepare("SELECT token_hash FROM sessions").get().token_hash.includes(token), false, "token not stored");
  const t2 = await users.createSession(conn, u.id, 1);
  await users.updateUser(conn, u.id, { active: false });
  assert.equal(await users.sessionUser(conn, t2), null);
  assert.equal(await users.checkLogin(conn, "u@x.com", PW), null);
});

// ---- through the real web server
async function withServer(fn) {
  const conn = await openRepo({ dbFile: ":memory:" });
  await saveData(conn, makeFakeData());
  await users.createUser(conn, { email: "boss@x.com", name: "Boss", role: "admin", password: PW });
  await users.createUser(conn, { email: "asha@x.com", name: "Asha", role: "user", member: "Asha Patil", password: PW });
  await users.createUser(conn, { email: "new@x.com", name: "New", role: "user", password: PW });
  const server = createApp(conn).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (path, { method = "GET", body, cookie, headers = {} } = {}) => fetch(base + path, {
    method, redirect: "manual",
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: body && JSON.stringify(body),
  });
  const login = async (email, password = PW) => {
    const res = await call("/api/login", { method: "POST", body: { email, password } });
    assert.equal(res.status, 200, `login ${email}`);
    return res.headers.get("set-cookie").split(";")[0];
  };
  try { await fn({ call, login, conn }); } finally { server.close(); }
}

test("without login: pages redirect to /login and the API says 401", () => withServer(async ({ call }) => {
  for (const p of ["/", "/users", "/account"]) {
    const res = await call(p);
    assert.equal(res.status, 302, p);
    assert.match(res.headers.get("location"), /^\/login\?next=/);
  }
  assert.equal((await call("/login")).status, 200);
  assert.equal((await call("/api/dashboard")).status, 401);
  assert.equal((await call("/api/users")).status, 401);
  assert.equal((await call("/api/health")).status, 200);
}));

test("login cookie is HttpOnly; wrong password gives one generic message", () => withServer(async ({ call }) => {
  const ok = await call("/api/login", { method: "POST", body: { email: "BOSS@x.com", password: PW } });
  assert.match(ok.headers.get("set-cookie"), /HttpOnly/i);
  assert.match(ok.headers.get("set-cookie"), /SameSite=Lax/i);
  const bad = await call("/api/login", { method: "POST", body: { email: "boss@x.com", password: "nope nope nope" } });
  const unknown = await call("/api/login", { method: "POST", body: { email: "ghost@x.com", password: PW } });
  assert.equal(bad.status, 401);
  assert.deepEqual(await bad.json(), await unknown.json());
}));

test("too many wrong passwords are blocked for a while", () => withServer(async ({ call }) => {
  for (let i = 0; i < 5; i++) await call("/api/login", { method: "POST", body: { email: "boss@x.com", password: "wrong wrong" } });
  const res = await call("/api/login", { method: "POST", body: { email: "boss@x.com", password: PW } });
  assert.equal(res.status, 429);
}));

test("admin team view = registered users only; a user sees only tickets they worked on", () => withServer(async ({ call, login, conn }) => {
  const boss = await login("boss@x.com");
  let admin = await (await call("/api/dashboard", { cookie: boss })).json();
  // Only Asha has a login with a Jira person: she is the whole team, and others' tickets are left out
  assert.equal(admin.registered, 1);
  assert.deepEqual(admin.members.map(m => m.name), ["Asha Patil"]);
  assert.ok(admin.tickets.every(t => t.assignee === "Asha Patil" || t.assignee === null));
  // Registering Neha adds her (and her tickets) to the team view
  await users.updateUser(conn, (await users.findByEmail(conn, "new@x.com")).id, { member: "Neha Rao" });
  admin = await (await call("/api/dashboard", { cookie: boss })).json();
  assert.deepEqual(admin.members.map(m => m.name), ["Asha Patil", "Neha Rao"]);
  assert.ok(admin.tickets.some(t => t.assignee === "Neha Rao"));
  await users.updateUser(conn, (await users.findByEmail(conn, "new@x.com")).id, { member: null });

  const mine = await (await call("/api/dashboard", { cookie: await login("asha@x.com") })).json();
  assert.ok(mine.tickets.length > 0);
  const worked = new Set(await workedOnKeys(conn, "Asha Patil"));
  assert.ok(mine.tickets.every(t => worked.has(t.key)));
  assert.ok(mine.tickets.length < admin.tickets.length, "not everyone's tickets");
  assert.deepEqual(mine.members.map(m => m.name), ["Asha Patil"]);
  const week = await (await call("/api/dashboard?days=7", { cookie: await login("asha@x.com") })).json();
  assert.equal(week.days, 7);
  assert.equal(mine.user.role, "user");

  const unlinked = await (await call("/api/dashboard", { cookie: await login("new@x.com") })).json();
  assert.equal(unlinked.tickets.length, 0);
}));

test("only admins can manage users; users cannot open the users page", () => withServer(async ({ call, login }) => {
  const asha = await login("asha@x.com");
  assert.equal((await call("/api/users", { cookie: asha })).status, 403);
  assert.equal((await call("/api/users", { method: "POST", cookie: asha, body: { email: "z@x.com", name: "Z", role: "admin", password: PW } })).status, 403);
  assert.equal((await call("/users", { cookie: asha })).headers.get("location"), "/");

  const boss = await login("boss@x.com");
  const created = await call("/api/users", { method: "POST", cookie: boss,
    body: { email: "neha@x.com", name: "Neha", role: "user", member: "Neha Rao", password: PW } });
  assert.equal(created.status, 201);
  const list = await (await call("/api/users", { cookie: boss })).json();
  assert.equal(list.users.length, 4);
  assert.ok(list.users.every(u => !("password_hash" in u)));
  assert.ok(list.members.includes("Neha Rao"));
  const dup = await call("/api/users", { method: "POST", cookie: boss, body: { email: "neha@x.com", name: "N", role: "user", password: PW } });
  assert.equal(dup.status, 400);
  assert.match((await dup.json()).error, /already exists/);
}));

test("admin cannot lock themselves out; disabling a user logs them out", () => withServer(async ({ call, login }) => {
  const boss = await login("boss@x.com");
  const { users: list } = await (await call("/api/users", { cookie: boss })).json();
  const me = list.find(u => u.email === "boss@x.com"), asha = list.find(u => u.email === "asha@x.com");
  assert.equal((await call(`/api/users/${me.id}`, { method: "PATCH", cookie: boss, body: { active: false } })).status, 400);

  const ashaCookie = await login("asha@x.com");
  assert.equal((await call(`/api/users/${asha.id}`, { method: "PATCH", cookie: boss, body: { active: false } })).status, 200);
  assert.equal((await call("/api/dashboard", { cookie: ashaCookie })).status, 401);
}));

test("logout ends the session; password change needs the current password", () => withServer(async ({ call, login }) => {
  const c = await login("asha@x.com");
  const wrong = await call("/api/me/password", { method: "POST", cookie: c, body: { current: "not it at all", password: "a brand new password" } });
  assert.equal(wrong.status, 400);
  const ok = await call("/api/me/password", { method: "POST", cookie: c, body: { current: PW, password: "a brand new password" } });
  assert.equal(ok.status, 200);
  assert.equal((await call("/api/dashboard", { cookie: c })).status, 401, "old session ended");
  const fresh = await login("asha@x.com", "a brand new password");
  await call("/api/logout", { method: "POST", cookie: fresh, body: {} });
  assert.equal((await call("/api/dashboard", { cookie: fresh })).status, 401);
}));

test("changes from another website or without JSON are blocked", () => withServer(async ({ call, login }) => {
  const boss = await login("boss@x.com");
  const evil = await call("/api/users", { method: "POST", cookie: boss, headers: { Origin: "https://evil.example" },
    body: { email: "e@x.com", name: "E", role: "admin", password: PW } });
  assert.equal(evil.status, 403);
  const form = await fetch(evil.url, { method: "POST", headers: { Cookie: boss, "Content-Type": "application/x-www-form-urlencoded" },
    body: "email=e@x.com&name=E&role=admin&password=xxxxxxxxxxxx" });
  assert.equal(form.status, 415);
}));

test("admin View as: exactly what that user sees; a user cannot use it to see someone else", () => withServer(async ({ call, login }) => {
  const asha = await login("asha@x.com");
  const own = await (await call("/api/dashboard?days=30", { cookie: asha })).json();
  const boss = await login("boss@x.com");
  const viewed = await (await call("/api/dashboard?days=30&as=Asha%20Patil", { cookie: boss })).json();
  assert.equal(viewed.viewAs, "Asha Patil");
  assert.deepEqual(viewed.tickets.map(t => t.key), own.tickets.map(t => t.key));
  assert.deepEqual(viewed.members.map(m => m.name), ["Asha Patil"]);
  assert.deepEqual(viewed.people.map(p => p.name), ["Asha Patil"], "only registered users with a Jira person");

  const sneaky = await (await call("/api/dashboard?days=30&as=Neha%20Rao", { cookie: asha })).json();
  assert.equal(sneaky.viewAs, null);
  assert.deepEqual(sneaky.tickets.map(t => t.key), own.tickets.map(t => t.key), "as= is ignored for users");
  assert.deepEqual(sneaky.people, []);
}));
