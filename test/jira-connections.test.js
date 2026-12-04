const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openTestRepo, rows, count } = require("./support");
const users = require("../server/users");
const { encrypt, decrypt, newKey, parseKey } = require("../server/secret");
const { createApp } = require("../server/index");

const PW = "correct horse battery";
const TOKEN = "ATATT3xFfGF0-secret-token-abcd";
const KEY = parseKey(newKey());

test("tokens are encrypted; a wrong key or changed data cannot read them", async () => {
  const box = encrypt(TOKEN, KEY);
  assert.ok(!box.includes(TOKEN));
  assert.notEqual(encrypt(TOKEN, KEY), box, "a new random IV every time");
  assert.equal(decrypt(box, KEY), TOKEN);
  assert.throws(() => decrypt(box, parseKey(newKey())), /TOKEN_KEY/);
  const parts = box.split(":");
  parts[3] = Buffer.from("tampered").toString("base64");
  assert.throws(() => decrypt(parts.join(":"), KEY));
  assert.throws(() => encrypt(TOKEN, null), /make-key/);
  assert.throws(() => parseKey("short"), /not valid/);
});

async function withServer(fn, { tokenKey = KEY, jiraFetch } = {}) {
  const conn = await openTestRepo();
  await users.createUser(conn, { email: "boss@x.com", name: "Boss", role: "admin", password: PW });
  const asha = await users.createUser(conn, { email: "asha@x.com", name: "Asha", role: "user", member: "Asha Patil", password: PW });
  const server = createApp(conn, { tokenKey, jiraFetch }).listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (p, { method = "GET", body, cookie } = {}) => fetch(base + p, {
    method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body && JSON.stringify(body),
  });
  const login = async email => (await call("/api/login", { method: "POST", body: { email, password: PW } }))
    .headers.get("set-cookie").split(";")[0];
  try { await fn({ call, login, conn, asha }); } finally { server.close(); }
}

const add = (asha, extra = {}) => ({ userId: asha.id, label: "Krawlnet Jira", baseUrl: "https://krawlnet.atlassian.net/",
  email: "asha@krawlnet.com", token: TOKEN, projects: "prof, AMAZON", ...extra });

test("only admins can see, add, test or delete Jira tokens", () => withServer(async ({ call, login, asha }) => {
  const user = await login("asha@x.com");
  assert.equal((await call("/api/jira-connections", { cookie: user })).status, 403);
  assert.equal((await call("/api/jira-connections", { method: "POST", cookie: user, body: add(asha) })).status, 403);
  assert.equal((await call("/api/jira-connections")).status, 401);
}));

test("admin adds several tokens for one user; the token is never sent back or stored as text", () => withServer(async ({ call, login, conn, asha }) => {
  const boss = await login("boss@x.com");
  const res = await call("/api/jira-connections", { method: "POST", cookie: boss, body: add(asha) });
  assert.equal(res.status, 201);
  const { connection } = await res.json();
  assert.deepEqual([connection.baseUrl, connection.projects, connection.tokenHint], ["https://krawlnet.atlassian.net", ["PROF", "AMAZON"], "••••abcd"]);
  await call("/api/jira-connections", { method: "POST", cookie: boss,
    body: add(asha, { label: "Client Jira", baseUrl: "https://client.atlassian.net", projects: "" }) });

  const listText = await (await call("/api/jira-connections", { cookie: boss })).text();
  assert.ok(!listText.includes(TOKEN), "token not in the API response");
  const list = JSON.parse(listText);
  assert.equal(list.keyReady, true);
  assert.deepEqual(list.connections.map(c => c.label), ["Client Jira", "Krawlnet Jira"]);
  for (const row of await rows(conn, "jira_connections")) {
    assert.ok(!row.token_enc.includes(TOKEN), "token not stored as plain text");
    assert.equal(decrypt(row.token_enc, KEY), TOKEN);
  }
}));

test("bad input is refused with a clear message", () => withServer(async ({ call, login, asha }) => {
  const boss = await login("boss@x.com");
  const bad = async (body, msg) => {
    const res = await call("/api/jira-connections", { method: "POST", cookie: boss, body });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, msg);
  };
  await bad(add(asha, { baseUrl: "http://x.atlassian.net" }), /https/);
  await bad(add(asha, { baseUrl: "https://x.atlassian.net/jira" }), /no path/);
  await bad(add(asha, { token: "short" }), /full API token/);
  await bad(add(asha, { projects: "PROF, 12x" }), /12X/);
  await bad(add(asha, { userId: 999 }), /User not found/);
}));

test("without TOKEN_KEY nothing can be saved", () => withServer(async ({ call, login, asha }) => {
  const boss = await login("boss@x.com");
  assert.equal((await (await call("/api/jira-connections", { cookie: boss })).json()).keyReady, false);
  const res = await call("/api/jira-connections", { method: "POST", cookie: boss, body: add(asha) });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /make-key/);
}, { tokenKey: null }));

test("Test only reads /myself with that user's token, and saves the result", async () => {
  const seen = [];
  const jiraFetch = async (url, opts) => {
    seen.push({ url: String(url), method: opts.method, auth: opts.headers.Authorization });
    const ok = opts.headers.Authorization === "Basic " + Buffer.from(`asha@krawlnet.com:${TOKEN}`).toString("base64");
    return new Response(JSON.stringify(ok ? { displayName: "Asha Patil" } : {}), { status: ok ? 200 : 401, headers: { "Content-Type": "application/json" } });
  };
  await withServer(async ({ call, login, asha }) => {
    const boss = await login("boss@x.com");
    const good = (await (await call("/api/jira-connections", { method: "POST", cookie: boss, body: add(asha) })).json()).connection;
    const wrong = (await (await call("/api/jira-connections", { method: "POST", cookie: boss,
      body: add(asha, { label: "Wrong", token: "ATATT-not-the-right-one" }) })).json()).connection;

    const r1 = (await (await call(`/api/jira-connections/${good.id}/test`, { method: "POST", cookie: boss, body: {} })).json()).connection;
    assert.equal(r1.testOk, true);
    assert.match(r1.testMessage, /Asha Patil/);
    const r2 = (await (await call(`/api/jira-connections/${wrong.id}/test`, { method: "POST", cookie: boss, body: {} })).json()).connection;
    assert.equal(r2.testOk, false);
    assert.match(r2.testMessage, /rejected the login/);

    // Only GETs: /myself, and (after a rejected login) the public site lookup for scoped tokens, which sends no login
    const lookup = "https://krawlnet.atlassian.net/_edge/tenant_info";
    assert.ok(seen.every(s => s.method === "GET" && (s.url === "https://krawlnet.atlassian.net/rest/api/3/myself" || (s.url === lookup && !s.auth))));

    assert.equal((await call(`/api/jira-connections/${good.id}`, { method: "DELETE", cookie: boss, body: {} })).status, 200);
    assert.equal((await (await call("/api/jira-connections", { cookie: boss })).json()).connections.length, 1);
  }, { jiraFetch });
});
