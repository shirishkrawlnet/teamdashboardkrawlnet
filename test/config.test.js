const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { loadConfig, ConfigError } = require("../server/config");

const jira = {
  JIRA_BASE_URL: "https://acme.atlassian.net/",
  JIRA_EMAIL: "me@acme.com",
  JIRA_API_TOKEN: "secret",
};

test("works with an empty .env: no Jira, default database file", () => {
  const c = loadConfig({});
  assert.equal(c.port, 3000);
  assert.equal(c.jira, null);
  assert.equal(c.dbFile, path.join(__dirname, "..", "data", "team-status.db"));
});

test("Jira values are ignored unless a Jira script asks for them", () => {
  assert.equal(loadConfig({ JIRA_BASE_URL: "https://your-site.atlassian.net" }).jira, null);
});

test("Jira script: valid values load and the base URL is trimmed", () => {
  assert.equal(loadConfig(jira, { needJira: true }).jira.baseUrl, "https://acme.atlassian.net");
});

test("Jira script: missing values are all reported together", () => {
  assert.throws(() => loadConfig({}, { needJira: true }), err =>
    err instanceof ConfigError && /JIRA_EMAIL/.test(err.message) && /JIRA_API_TOKEN/.test(err.message));
});

test("Jira script: http or example site URL is rejected", () => {
  assert.throws(() => loadConfig({ ...jira, JIRA_BASE_URL: "http://acme.atlassian.net" }, { needJira: true }), /https/);
  assert.throws(() => loadConfig({ ...jira, JIRA_BASE_URL: "https://your-site.atlassian.net" }, { needJira: true }), /example value/);
});

test("bad PORT is rejected", () => {
  assert.throws(() => loadConfig({ PORT: "abc" }), /PORT/);
});
