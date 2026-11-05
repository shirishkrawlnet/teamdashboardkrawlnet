const path = require("path");
const express = require("express");
const { loadConfig } = require("./config");
const db = require("./db");
const { getDashboard } = require("./dashboard");
const { createAuth, sameSiteOnly } = require("./auth");
const { dataRoutes } = require("./data-routes");
const { adminRoutes } = require("./admin-routes");
const { jiraConnectionRoutes } = require("./jira-connections");
const { createSyncer } = require("./jira/sync");
const { getTimeline, timelinePeople } = require("./timeline");

const PUBLIC = path.join(__dirname, "..", "public");
const page = name => (req, res) => res.sendFile(path.join(PUBLIC, name));

// jiraFetch: only for tests, to answer Jira calls without a network
function createApp(conn, { jiraLinkBase = null, sessionHours = 12, secureCookie = false, tokenKey = null, jiraFetch } = {}) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", false);
  app.use((req, res, next) => {
    res.set({ "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "same-origin" });
    next();
  });

  const auth = createAuth(conn, { sessionHours, secureCookie });
  // Read-only Jira sync with the tokens saved on the Users page; start() turns on the timer
  const syncer = createSyncer(conn, { tokenKey, jiraFetch });
  app.locals.syncer = syncer;
  app.use(auth.loadUser);

  app.get("/api/health", (req, res) => {
    const dbOk = db.ping(conn);
    res.status(dbOk ? 200 : 503).json({ ok: dbOk, db: dbOk });
  });

  // Before auth.api: uploads need a bigger body limit than auth.api's 20 KB
  app.use("/api/data", sameSiteOnly, auth.requireAdmin, dataRoutes(conn, syncer));
  app.use("/api/admin", sameSiteOnly, auth.requireAdmin, adminRoutes(conn));
  app.use("/api/jira-connections", sameSiteOnly, auth.requireAdmin, jiraConnectionRoutes(conn, { tokenKey, jiraFetch }));
  app.use("/api", sameSiteOnly, auth.api);

  // Admins see everyone; a user sees only tickets assigned to their Jira person.
  // ?days= overrides the period from the Settings page.
  app.get("/api/dashboard", auth.requireUser, (req, res) => {
    const asked = parseInt(req.query.days, 10);
    const days = asked > 0 ? Math.min(asked, 365) : undefined;
    const onlyMember = req.user.role === "admin" ? undefined : req.user.member || "";
    res.json({ ...getDashboard(conn, { days, onlyMember }), jiraLinkBase, user: req.user });
  });

  // Timeline tab. A user always gets their own Jira person (the member= parameter is ignored);
  // an admin picks anyone.
  app.get("/api/timeline", auth.requireUser, (req, res) => {
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
    const isAdmin = req.user.role === "admin";
    const people = isAdmin ? timelinePeople(conn) : [];
    const member = isAdmin ? (req.query.member || people.find(p => !p.hidden)?.name || null) : req.user.member || null;
    res.json({ ...getTimeline(conn, member, { days }), people });
  });

  app.use("/api", (req, res) => res.status(404).json({ error: "Not found" }));

  // Pages: only the login page is open to everyone
  app.get("/login", (req, res, next) => (req.user ? res.redirect("/") : next()), page("login.html"));
  app.get(["/", "/index.html"], auth.pageFor("user"), page("index.html"));
  app.get("/account", auth.pageFor("user"), page("account.html"));
  app.get("/users", auth.pageFor("admin"), page("users.html"));
  app.get("/data", auth.pageFor("admin"), page("data.html"));
  app.get("/settings", auth.pageFor("admin"), page("settings.html"));
  app.get("/app.css", page("app.css"));
  app.get("/csv-trim.js", page("csv-trim.js"));
  app.get("/timeline.js", page("timeline.js"));

  app.use((err, req, res, next) => {
    console.error(err);
    res.status(500).json({ error: "Something went wrong on the server" });
  });
  return app;
}

function start() {
  const config = loadConfig();
  const conn = db.open(config.dbFile);
  const admins = conn.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1").get().n;
  const app = createApp(conn, config);
  app.locals.syncer.start();
  app.listen(config.port, () => {
    console.log(`Team Status running on http://localhost:${config.port}`);
    if (!admins) console.log("No admin yet. Stop the server (Ctrl+C) and run: npm run create-admin");
  });
}

if (require.main === module) {
  try { start(); } catch (err) { console.error(err.message); process.exit(1); }
}

module.exports = { createApp };
