// Admin only: Jira API tokens per user (Users page). A user can have several, for example one
// per Jira site or per group of projects. Tokens are encrypted at rest and never sent back to
// the browser. "Test" only reads /myself through the read-only Jira client.
const express = require("express");
const { createJiraClient } = require("./jira/client");
const { encrypt, decrypt, SecretError } = require("./secret");

class ConnError extends Error {}

const SITE = /^https:\/\/[a-z0-9.-]+$/i;
const PROJECT = /^[A-Z][A-Z0-9_]{0,49}$/;

const publicConn = c => ({
  id: c.id, userId: c.user_id, label: c.label, baseUrl: c.base_url, email: c.email,
  tokenHint: `••••${c.token_hint}`, projects: c.projects ? c.projects.split(",") : [],
  created: c.created, testedAt: c.tested_at, testOk: c.test_ok == null ? null : !!c.test_ok, testMessage: c.test_message,
});

function checkInput(b) {
  const label = String(b.label || "").trim();
  const baseUrl = String(b.baseUrl || "").trim().replace(/\/+$/, "");
  const email = String(b.email || "").trim();
  const token = String(b.token || "").trim();
  if (!label || label.length > 60) throw new ConnError("Name is required (up to 60 characters), e.g. \"Krawlnet Jira\"");
  if (!SITE.test(baseUrl)) throw new ConnError("Jira site must look like https://your-company.atlassian.net (https, no path)");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ConnError("Enter the email of the Jira account the token belongs to");
  if (token.length < 10 || token.length > 1000 || /\s/.test(token)) throw new ConnError("Paste the full API token (no spaces)");
  const projects = String(b.projects || "").toUpperCase().split(/[\s,;]+/).filter(Boolean);
  const bad = projects.filter(p => !PROJECT.test(p));
  if (bad.length) throw new ConnError(`Not a Jira project key: ${bad.join(", ")} (keys look like PROF or AMAZON)`);
  return { label, baseUrl, email, token, projects: [...new Set(projects)] };
}

function jiraConnectionRoutes(conn, { tokenKey = null, jiraFetch } = {}) {
  const api = express.Router();
  api.use(express.json({ limit: "20kb" }));
  const get = id => conn.prepare("SELECT * FROM jira_connections WHERE id = ?").get(id);

  api.get("/", (req, res) => {
    res.json({
      connections: conn.prepare("SELECT * FROM jira_connections ORDER BY user_id, label").all().map(publicConn),
      keyReady: !!tokenKey,
    });
  });

  // { userId, label, baseUrl, email, token, projects }
  api.post("/", (req, res) => {
    const userId = Number(req.body?.userId);
    if (!conn.prepare("SELECT 1 FROM users WHERE id = ?").get(userId)) throw new ConnError("User not found");
    const c = checkInput(req.body || {});
    const { lastInsertRowid } = conn.prepare(`INSERT INTO jira_connections
      (user_id, label, base_url, email, token_enc, token_hint, projects, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(userId, c.label, c.baseUrl, c.email, encrypt(c.token, tokenKey), c.token.slice(-4), c.projects.join(",") || null, Date.now());
    console.log(`${new Date().toISOString()} ${req.user.email} added Jira token "${c.label}" for user #${userId}`);
    res.status(201).json({ connection: publicConn(get(Number(lastInsertRowid))) });
  });

  api.delete("/:id", (req, res) => {
    const c = get(Number(req.params.id));
    if (!c) return res.status(404).json({ error: "Token not found" });
    conn.prepare("DELETE FROM jira_connections WHERE id = ?").run(c.id);
    console.log(`${new Date().toISOString()} ${req.user.email} deleted Jira token "${c.label}" of user #${c.user_id}`);
    res.json({ ok: true });
  });

  // Read-only check: who is this token? Saves the result so the page can show it.
  api.post("/:id/test", async (req, res, next) => {
    try {
      const c = get(Number(req.params.id));
      if (!c) return res.status(404).json({ error: "Token not found" });
      let ok = false, message;
      try {
        const jira = createJiraClient({ baseUrl: c.base_url, email: c.email, apiToken: decrypt(c.token_enc, tokenKey),
          maxRetries: 0, ...(jiraFetch ? { fetchImpl: jiraFetch } : {}) });
        const me = await jira.get("/rest/api/3/myself");
        ok = true;
        message = `Works: logged in to Jira as ${me.displayName || me.emailAddress || c.email}`;
      } catch (err) {
        message = err instanceof SecretError ? err.message : `Failed: ${err.message}`;
      }
      conn.prepare("UPDATE jira_connections SET tested_at = ?, test_ok = ?, test_message = ? WHERE id = ?")
        .run(Date.now(), ok ? 1 : 0, message, c.id);
      res.json({ connection: publicConn(get(c.id)) });
    } catch (err) { next(err); }
  });

  api.use((err, req, res, next) => {
    if (err instanceof ConnError || err instanceof SecretError) return res.status(400).json({ error: err.message });
    if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON" });
    next(err);
  });
  return api;
}

module.exports = { jiraConnectionRoutes };
