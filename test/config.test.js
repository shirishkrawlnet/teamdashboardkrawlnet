const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { loadConfig, ConfigError } = require("../server/config");

const db = { MONGODB_URI: "mongodb://127.0.0.1:27017" };
const jira = {
  JIRA_BASE_URL: "https://acme.atlassian.net/",
  JIRA_EMAIL: "me@acme.com",
  JIRA_API_TOKEN: "secret",
};

test("works with a minimal .env: no Jira, default database file", async () => {
  const c = loadConfig(db);
  assert.equal(c.port, 3000);
  assert.equal(c.jira, null);
  assert.equal(c.dbFile, path.join(__dirname, "..", "data", "team-status.db"));
});

test("Jira values are ignored unless a Jira script asks for them", async () => {
  assert.equal(loadConfig({ ...db, JIRA_BASE_URL: "https://your-site.atlassian.net" }).jira, null);
});

test("Jira script: valid values load and the base URL is trimmed", async () => {
  assert.equal(loadConfig({ ...db, ...jira }, { needJira: true }).jira.baseUrl, "https://acme.atlassian.net");
});

test("Jira script: missing values are all reported together", async () => {
  assert.throws(() => loadConfig({}, { needJira: true }), err =>
    err instanceof ConfigError && /JIRA_EMAIL/.test(err.message) && /JIRA_API_TOKEN/.test(err.message));
});

test("Jira script: http or example site URL is rejected", async () => {
  assert.throws(() => loadConfig({ ...jira, JIRA_BASE_URL: "http://acme.atlassian.net" }, { needJira: true }), /https/);
  assert.throws(() => loadConfig({ ...jira, JIRA_BASE_URL: "https://your-site.atlassian.net" }, { needJira: true }), /example value/);
});

test("database defaults to MongoDB, which needs a URI; SQLite is still allowed", async () => {
  assert.throws(() => loadConfig({}), /MONGODB_URI/);
  const c = loadConfig({ DB_DRIVER: "sqlite" });
  assert.equal(c.dbDriver, "sqlite");
  assert.equal(c.mongoDb, "team_status");
  assert.equal(loadConfig({ MONGODB_URI: "mongodb://127.0.0.1:27017" }).dbDriver, "mongodb");
  assert.throws(() => loadConfig({ DB_DRIVER: "oracle" }), /DB_DRIVER/);
  const m = loadConfig({ DB_DRIVER: "mongodb", MONGODB_URI: "mongodb://app:pw@db.internal:27017", MONGODB_DB: "ts" });
  assert.deepEqual([m.dbDriver, m.mongoUri, m.mongoDb], ["mongodb", "mongodb://app:pw@db.internal:27017", "ts"]);
});

test("bad PORT is rejected", async () => {
  assert.throws(() => loadConfig({ PORT: "abc" }), /PORT/);
});
