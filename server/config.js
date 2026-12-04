const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });
const { parseKey } = require("./secret");

const ROOT = path.join(__dirname, "..");
const JIRA_KEYS = ["JIRA_BASE_URL", "JIRA_EMAIL", "JIRA_API_TOKEN"];

class ConfigError extends Error {}

// Reads and checks settings from .env; throws one clear message listing every problem.
// Jira is optional: the app runs on fake or CSV data. Only pass needJira for Jira scripts.
function loadConfig(env = process.env, { needJira = false } = {}) {
  const val = k => (env[k] || "").trim();
  const problems = [];

  const port = val("PORT") ? Number(val("PORT")) : 3000;
  if (!Number.isInteger(port) || port < 1 || port > 65535) problems.push("PORT must be a number like 3000");

  const sessionHours = val("SESSION_HOURS") ? Number(val("SESSION_HOURS")) : 12;
  if (!(sessionHours > 0 && sessionHours <= 24 * 30)) problems.push("SESSION_HOURS must be a number of hours, like 12");
  // Turn on once the app runs on https (step 7); browsers then send the login cookie only over https
  const secureCookie = val("COOKIE_SECURE").toLowerCase() === "true";

  const dbFile =val("DB_FILE") === ":memory:" ? ":memory:" : path.resolve(ROOT, val("DB_FILE") || "data/team-status.db");

  // Which database: "mongodb" (default, MONGODB_URI) or "sqlite" (old file DB_FILE; kept until the company-server copy is done)
  const dbDriver = (val("DB_DRIVER") || "mongodb").toLowerCase();
  if (!["sqlite", "mongodb"].includes(dbDriver)) problems.push("DB_DRIVER must be sqlite or mongodb");
  const mongoUri = val("MONGODB_URI");
  if (dbDriver === "mongodb" && !/^mongodb(\+srv)?:\/\/.+/.test(mongoUri)) {
    problems.push("MONGODB_URI must look like mongodb://user:password@host:27017 (or set DB_DRIVER=sqlite to use the old file)");
  }
  const mongoDb = val("MONGODB_DB") || "team_status";
  if (!/^[A-Za-z0-9_-]{1,60}$/.test(mongoDb)) problems.push("MONGODB_DB must be a short name (letters, digits, _ or -)");

  // Only used to make ticket keys clickable links that open in your browser; never contacted
  const site = val("JIRA_BASE_URL").replace(/\/+$/, "");
  const jiraLinkBase = /^https:\/\/[^/]+$/.test(site) && !site.includes("your-site") ? `${site}/browse/` : null;

  let jira = null;
  if (needJira) {
    JIRA_KEYS.filter(k => !val(k)).forEach(k => problems.push(`${k} is missing`));
    const baseUrl = val("JIRA_BASE_URL").replace(/\/+$/, "");
    if (baseUrl && !/^https:\/\/[^/]+$/.test(baseUrl)) {
      problems.push("JIRA_BASE_URL must look like https://your-site.atlassian.net (https, no path)");
    }
    if (baseUrl.includes("your-site")) problems.push("JIRA_BASE_URL still has the example value");
    jira = { baseUrl, email: val("JIRA_EMAIL"), apiToken: val("JIRA_API_TOKEN") };
  }

  // Encrypts the per-user Jira tokens; optional until someone saves a token (npm run make-key)
  let tokenKey = null;
  try { tokenKey = parseKey(val("TOKEN_KEY")); } catch (err) { problems.push(err.message); }

  if (problems.length) {
    throw new ConfigError(`Fix your .env file:\n  - ${problems.join("\n  - ")}`);
  }

  return { port, dbDriver, dbFile, mongoUri, mongoDb, jira, jiraLinkBase, sessionHours, secureCookie, tokenKey };
}

module.exports = { loadConfig, ConfigError };
