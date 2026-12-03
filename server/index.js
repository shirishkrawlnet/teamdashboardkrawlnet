const path = require("path");
const express = require("express");
const { loadConfig } = require("./config");
const { openRepo } = require("./repo");
const { ah } = require("./async");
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

  app.get("/api/health", ah(async (req, res) => {
    const dbOk = await conn.ping();
    res.status(dbOk ? 200 : 503).json({ ok: dbOk, db: dbOk });
  }));

  // Before auth.api: uploads need a bigger body limit than auth.api's 20 KB
  app.use("/api/data", sameSiteOnly, auth.requireAdmin, dataRoutes(conn, syncer));
  app.use("/api/admin", sameSiteOnly, auth.requireAdmin, adminRoutes(conn));
  app.use("/api/jira-connections", sameSiteOnly, auth.requireAdmin, jiraConnectionRoutes(conn, { tokenKey, jiraFetch }));
  app.use("/api", sameSiteOnly, auth.api);

  // Admins see everyone, or with ?as=<Jira person> exactly what that user sees ("View as");
  // a user sees only tickets their Jira person worked on (?as= is ignored for users).
  // ?days= overrides the period from the Settings page.
  app.get("/api/dashboard", auth.requireUser, ah(async (req, res) => {
    const asked = parseInt(req.query.days, 10);
    const days = asked > 0 ? Math.min(asked, 365) : undefined;
    const isAdmin = req.user.role === "admin";
    const viewAs = isAdmin && typeof req.query.as === "string" && req.query.as.trim() ? req.query.as.trim() : null;
    const onlyMember = isAdmin ? viewAs ?? undefined : req.user.member || "";
    // The admin's whole-team view counts only registered users (a login with a Jira person)
    res.json({ ...await getDashboard(conn, { days, onlyMember, onlyRegistered: isAdmin && !viewAs }), jiraLinkBase, user: req.user,
      viewAs, people: isAdmin ? await timelinePeople(conn) : [] });
  }));

  // Timeline tab. A user always gets their own Jira person (the member= parameter is ignored);
  // an admin picks anyone.
  app.get("/api/timeline", auth.requireUser, ah(async (req, res) => {
    const days = Math.min(Math.max(parseInt(req.query.days, 10) || 30, 1), 365);
    const isAdmin = req.user.role === "admin";
    const people = isAdmin ? await timelinePeople(conn) : [];
    const member = isAdmin ? (req.query.member || people.find(p => !p.hidden)?.name || null) : req.user.member || null;
    res.json({ ...await getTimeline(conn, member, { days }), people });
  }));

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

async function start() {
  const config = loadConfig();
  const conn = await openRepo(config);
  const admins = await conn.countActiveAdmins();
  const app = createApp(conn, config);
  app.locals.syncer.start();
  app.listen(config.port, () => {
    console.log(`Team Status running on http://localhost:${config.port}`);
    if (!admins) console.log("No admin yet. Stop the server (Ctrl+C) and run: npm run create-admin");
  });
}

if (require.main === module) {
  start().catch(err => { console.error(err.message); process.exit(1); });
}

module.exports = { createApp };
