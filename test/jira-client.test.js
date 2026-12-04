const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const clientModule = require("../server/jira/client");
const { createJiraClient, ReadOnlyViolation, JiraError } = clientModule;

// Fake fetch that records calls and replies from a queue
function fakeFetch(...replies) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url: String(url), ...init });
    const r = replies.shift() || { status: 200, json: {} };
    return {
      status: r.status, ok: r.status >= 200 && r.status < 300,
      headers: { get: h => (r.headers || {})[h.toLowerCase()] ?? null },
      json: async () => r.json, text: async () => JSON.stringify(r.json || ""),
    };
  };
  fn.calls = calls;
  return fn;
}
const make = (fetchImpl, extra = {}) => createJiraClient({
  baseUrl: "https://acme.atlassian.net/", email: "a@b.c", apiToken: "tok", fetchImpl, sleep: async () => {}, ...extra });

// ---------- read-only guarantees

test("module exports no generic request function", () => {
  assert.deepEqual(Object.keys(clientModule).sort(), ["JiraError", "ReadOnlyViolation", "createJiraClient"]);
});

test("client exposes only read methods and cannot be extended", () => {
  const c = make(fakeFetch());
  assert.deepEqual(Object.keys(c).sort(), ["get", "getAllPages", "searchAll", "searchJql"]);
  assert.ok(Object.isFrozen(c));
});

test("write-style paths are blocked before any network call", async () => {
  const f = fakeFetch();
  const c = make(f);
  for (const p of [
    "/rest/api/3/issue/PROF-1/transitions",
    "/rest/api/3/issue/PROF-1",
    "/rest/api/3/issue",
    "/rest/api/3/issue/PROF-1/assignee",
    "/rest/api/3/issue/PROF-1/attachments",
    "/rest/api/3/issue/bulk",
    "/rest/api/3/myself?x=1",
    "/rest/api/3/issue/PROF-1/comment/../transitions",
  ]) {
    await assert.rejects(c.get(p), ReadOnlyViolation, p);
  }
  assert.equal(f.calls.length, 0);
});

test("allowed read paths go out as GET with auth", async () => {
  const f = fakeFetch({ status: 200, json: { displayName: "Shirish" } });
  const me = await make(f).get("/rest/api/3/myself");
  assert.equal(me.displayName, "Shirish");
  assert.equal(f.calls[0].method, "GET");
  assert.equal(f.calls[0].url, "https://acme.atlassian.net/rest/api/3/myself");
  assert.equal(f.calls[0].headers.Authorization, "Basic " + Buffer.from("a@b.c:tok").toString("base64"));
  assert.equal(f.calls[0].body, undefined);
});

test("searchJql is the only POST and always targets /search/jql", async () => {
  const f = fakeFetch({ status: 200, json: { issues: [] } });
  await make(f).searchJql({ jql: "project = PROF" });
  assert.equal(f.calls[0].method, "POST");
  assert.equal(f.calls[0].url, "https://acme.atlassian.net/rest/api/3/search/jql");
});

test("source code never sends PUT/PATCH/DELETE and only client.js calls fetch", () => {
  const root = path.join(__dirname, "..");
  const files = [];
  const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).forEach(e => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p); else if (p.endsWith(".js")) files.push(p);
  });
  ["server", "scripts"].forEach(d => walk(path.join(root, d)));
  for (const file of files) {
    const src = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(src, /method:\s*["'`](PUT|PATCH|DELETE)/i, file);
    if (!file.endsWith(path.join("jira", "client.js"))) assert.doesNotMatch(src, /\bfetch\s*\(/, `${file} must use the Jira client`);
  }
});

// ---------- behaviour

test("query params are added to the URL", async () => {
  const f = fakeFetch({ status: 200, json: { values: [], isLast: true } });
  await make(f).get("/rest/api/3/project/search", { startAt: 0, maxResults: 50 });
  assert.equal(f.calls[0].url, "https://acme.atlassian.net/rest/api/3/project/search?startAt=0&maxResults=50");
});

test("retries on 429 using Retry-After", async () => {
  const waits = [];
  const f = fakeFetch({ status: 429, headers: { "retry-after": "2" } }, { status: 200, json: { ok: 1 } });
  const res = await make(f, { sleep: async ms => waits.push(ms) }).get("/rest/api/3/myself");
  assert.deepEqual(res, { ok: 1 });
  assert.deepEqual(waits, [2000]);
});

test("gives up after max retries on 5xx", async () => {
  const f = fakeFetch(...Array(4).fill({ status: 503 }));
  await assert.rejects(make(f).get("/rest/api/3/myself"), e => e instanceof JiraError && e.status === 503);
  assert.equal(f.calls.length, 4);
});

test("401 gives a friendly message", async () => {
  const f = fakeFetch({ status: 401, json: {} });
  await assert.rejects(make(f).get("/rest/api/3/myself"), /rejected the login: the email and API token do not match/);
});

test("a scoped token: after a 401 the client retries through api.atlassian.com and stays there", async () => {
  const f = fakeFetch(
    { status: 401, json: {} },
    { status: 200, json: { cloudId: "1a2b3c4d-0000-1111-2222-333344445555" } },
    { status: 200, json: { displayName: "Vinay" } },
    { status: 200, json: { values: [], isLast: true } });
  const c = make(f);
  assert.equal((await c.get("/rest/api/3/myself")).displayName, "Vinay");
  assert.deepEqual(f.calls.map(x => x.url), [
    "https://acme.atlassian.net/rest/api/3/myself",
    "https://acme.atlassian.net/_edge/tenant_info",
    "https://api.atlassian.com/ex/jira/1a2b3c4d-0000-1111-2222-333344445555/rest/api/3/myself"]);
  assert.equal(f.calls[1].headers.Authorization, undefined, "the lookup sends no login");
  assert.equal(f.calls[1].method, "GET");
  await c.get("/rest/api/3/project/search");
  assert.match(f.calls[3].url, /^https:\/\/api\.atlassian\.com\/ex\/jira\/1a2b3c4d.*\/rest\/api\/3\/project\/search$/);
  assert.equal(f.calls[3].headers.Authorization, f.calls[0].headers.Authorization, "same credentials");
});

test("a scoped token that is also rejected on the gateway gives the scoped-token message", async () => {
  const f = fakeFetch({ status: 401 }, { status: 200, json: { cloudId: "1a2b3c4d-0000-1111-2222-333344445555" } }, { status: 401 });
  await assert.rejects(make(f).get("/rest/api/3/myself"), e => e instanceof JiraError && e.status === 401 && /read:jira-work/.test(e.message));
  assert.equal(f.calls.length, 3);
});

test("a normal token is not affected, and the gateway is tried only once", async () => {
  const f = fakeFetch({ status: 200, json: { ok: 1 } });
  await make(f).get("/rest/api/3/myself");
  assert.equal(f.calls.length, 1);
  const g = fakeFetch({ status: 401 }, { status: 404 }, { status: 401 }, { status: 401 });
  const c = make(g);
  await assert.rejects(c.get("/rest/api/3/myself"), /email and API token do not match/);
  await assert.rejects(c.get("/rest/api/3/myself"), /email and API token do not match/);
  assert.equal(g.calls.filter(x => x.url.includes("tenant_info")).length, 1);
});

test("getAllPages follows startAt until isLast", async () => {
  const f = fakeFetch(
    { status: 200, json: { values: [{ key: "A" }, { key: "B" }], isLast: false } },
    { status: 200, json: { values: [{ key: "C" }], isLast: true } });
  const all = await make(f).getAllPages("/rest/api/3/project/search", {}, "values", 2);
  assert.deepEqual(all.map(p => p.key), ["A", "B", "C"]);
  assert.match(f.calls[1].url, /startAt=2/);
});

test("getAllPages stops on total for comment-style responses", async () => {
  const f = fakeFetch(
    { status: 200, json: { comments: [{ id: 1 }, { id: 2 }], total: 3 } },
    { status: 200, json: { comments: [{ id: 3 }], total: 3 } });
  const all = await make(f).getAllPages("/rest/api/3/issue/PROF-7/comment", {}, "comments", 2);
  assert.equal(all.length, 3);
  assert.equal(f.calls.length, 2);
});

test("searchAll follows nextPageToken", async () => {
  const f = fakeFetch(
    { status: 200, json: { issues: [{ key: "PROF-1" }], nextPageToken: "t2" } },
    { status: 200, json: { issues: [{ key: "PROF-2" }], isLast: true } });
  const all = await make(f).searchAll({ jql: "project = PROF" });
  assert.deepEqual(all.map(i => i.key), ["PROF-1", "PROF-2"]);
  assert.equal(JSON.parse(f.calls[1].body).nextPageToken, "t2");
});
